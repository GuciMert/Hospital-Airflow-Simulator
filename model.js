/* Hospital Airflow Simulator: model core (independent of the DOM).
 * Zonal (well-mixed) airflow + contaminant + heat/moisture model of an AII room and its corridor.
 * Units are SI inside (m, s, kg, Pa, °C for temperatures); parameters are entered in the units noted in DEFAULTS.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HHS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- constants ---------- */
  var G = 9.80665;          // m/s2
  var R_DA = 287.042;       // J/(kg K), dry air
  var HFG = 2.45e6;         // J/kg, latent heat of vaporisation near room temperature
  var P0 = 101325;          // Pa
  var R_U = 8.314462;       // J/(mol K)
  var T_STD = 273.15;       // K, reference temperature of the CO2 generation rate

  var NB = 6;               // particle size bins
  var BINS = [[0.1, 0.3], [0.3, 0.5], [0.5, 1.0], [1.0, 2.5], [2.5, 5.0], [5.0, 10.0]]; // µm
  var NSP = 8;              // transported species per zone: quanta, 6 bins, CO2
  var SQ = 0, SN = 1, SCO2 = 7;
  // state: species of room, corridor and anteroom, then their humidity ratios, then the two inhaled doses
  var IR = 0, IC = NSP, IA = 2 * NSP, IWR = 3 * NSP, IWC = IWR + 1, IWA = IWR + 2, IDR = IWR + 3, IDC = IWR + 4, NY = IWR + 5;
  var DP_MIN = -2.5;        // Pa, room minus corridor: the pressure difference CDC and ASHRAE 170 ask of an AII room
  var DOOR_FORCE_MAX = 133; // N, force allowed to set a door in motion (NFPA 101, as used for pressure limits in NFPA 92)

  /* ---------- psychrometrics ---------- */
  // Saturation vapour pressure over water, Pa (Buck 1996).
  function pSat(Tc) { return 611.21 * Math.exp((18.678 - Tc / 234.5) * (Tc / (257.14 + Tc))); }
  function wFromRH(Tc, rh, p) { var pv = rh * pSat(Tc); return 0.621945 * pv / (p - pv); }
  function rhFromW(Tc, w, p) { return (w * p / (0.621945 + w)) / pSat(Tc); }
  // Density of moist air, kg (moist air) per m3.
  function rhoAir(Tc, w, p) { return p * (1 + w) / (R_DA * (Tc + 273.15) * (1 + 1.607858 * w)); }
  // Standard atmosphere pressure at altitude (m), Pa.
  function pAtm(alt) { return P0 * Math.pow(1 - 2.25577e-5 * alt, 5.2559); }

  /* ---------- aerosol mechanics (Hinds 1999) ---------- */
  function muAir(Tk) { return 1.716e-5 * Math.pow(Tk / 273.15, 1.5) * (273.15 + 110.4) / (Tk + 110.4); }
  function meanFreePath(Tk, p) {
    var T0 = 293.15;
    return 0.066e-6 * (P0 / p) * (Tk / T0) * ((1 + 110.4 / T0) / (1 + 110.4 / Tk));
  }
  function slip(d, Tk, p) { var l = meanFreePath(Tk, p); return 1 + (l / d) * (2.34 + 1.05 * Math.exp(-0.39 * d / l)); }
  function vSettle(d, rhoP, Tk, p) { return rhoP * d * d * G * slip(d, Tk, p) / (18 * muAir(Tk)); }

  /* ---------- lognormal helpers ---------- */
  function erf(x) {
    var s = x < 0 ? -1 : 1; x = Math.abs(x);
    var t = 1 / (1 + 0.3275911 * x);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }
  function Phi(z) { return 0.5 * (1 + erf(z / Math.SQRT2)); }
  // Fraction of a lognormal mass distribution (MMD, GSD) between d1 and d2 (same units as MMD).
  function lognFrac(d1, d2, mmd, gsd) {
    var s = Math.log(gsd);
    return Phi(Math.log(d2 / mmd) / s) - (d1 > 0 ? Phi(Math.log(d1 / mmd) / s) : 0);
  }
  // Integral of d^-3 f_m(d) over [d1,d2] for the same distribution (units: MMD^-3).
  function lognInvCube(d1, d2, mmd, gsd) {
    var s = Math.log(gsd), k = Math.exp(-3 * Math.log(mmd) + 4.5 * s * s);
    var a = (Math.log(d2 / mmd) + 3 * s * s) / s, b = d1 > 0 ? (Math.log(d1 / mmd) + 3 * s * s) / s : -Infinity;
    return k * (Phi(a) - (b === -Infinity ? 0 : Phi(b)));
  }

  /* ---------- filters (ASHRAE 52.2 minimum composite efficiencies E1/E2/E3) ---------- */
  var FILTERS = {
    none:   { label: 'None',    E: [0, 0, 0] },
    merv8:  { label: 'MERV 8',  E: [0.10, 0.20, 0.70] },   // E1 is not rated for MERV 8; 10 % is an assumption
    merv13: { label: 'MERV 13', E: [0.50, 0.85, 0.90] },
    merv14: { label: 'MERV 14', E: [0.75, 0.90, 0.95] },
    merv16: { label: 'MERV 16', E: [0.95, 0.95, 0.95] },
    hepa:   { label: 'HEPA',    E: [0.9997, 0.9997, 0.9997] }
  };
  function filterEff(key, dUm) { var E = (FILTERS[key] || FILTERS.none).E; return dUm < 1.0 ? E[0] : (dUm < 3.0 ? E[1] : E[2]); }

  /* ---------- presets ---------- */
  var CITIES = {
    istanbul: {
      name: 'Istanbul', alt: 37, pm25: 15.3, pm10: 35.8,
      seasons: { cold: { label: 'January', T: 6.8, RH: 0.78 }, warm: { label: 'July', T: 24.7, RH: 0.63 } }
    },
    warsaw: {
      name: 'Warsaw', alt: 106, pm25: 13.4, pm10: 20.0,
      seasons: { cold: { label: 'January', T: -1.5, RH: 0.87 }, warm: { label: 'July', T: 19.8, RH: 0.69 } }
    },
    nairobi: {
      name: 'Nairobi', alt: 1795, pm25: 14.4, pm10: 28.8,
      seasons: { cold: { label: 'July', T: 17.5, RH: 0.70 }, warm: { label: 'February', T: 21.2, RH: 0.58 } }
    }
  };
  var PATHOGENS = {
    tb_outbreak: { label: 'Tuberculosis, outbreak case', q: 12.7 },
    tb_average:  { label: 'Tuberculosis, average patient', q: 1.25 },
    influenza:   { label: 'Influenza', q: 100 },
    measles_avg: { label: 'Measles, average case', q: 570 },
    measles_idx: { label: 'Measles, index case of a school outbreak', q: 5580 }
  };

  var DEFAULTS = {
    // geometry
    V_R: 45.36, H_R: 2.7, V_C: 97.2, H_C: 2.7,           // m3, m
    // anteroom between room and corridor (off by default): 3.0 m2 of floor; supplied at 10.5 air changes and not exhausted,
    // so that its air passes into the room; gap of its corridor door; seconds a person waits in it between the two doors.
    // It has the temperature and the ceiling height of the corridor.
    anteroom: false, V_A: 8.1, Qs_A: 85, Qe_A: 0, A_door2_closed: 0.027, tAnte: 60,   // -, m3, m3/h, m3/h, m2, s
    // ventilation; the mixing factor is the nominal air change rate over the effective one. Rooms with ceiling supply and
    // return span 1.12-1.45 when the supply air is warmer than the room (Fisk et al. 1997); 1.2 was reported for a room the
    // size of a single patient room (Oklahoma isolation-capacity guidance, App. A.1, no longer retrievable)
    Qs_R: 380, Qe_R: 600, ACH_C: 2, fOA: 0.30, K_mix: 1.2, // m3/h, m3/h, 1/h, -, -
    // leakage and door
    A_door_closed: 0.027, A_env_int: 0.0145, A_env_ext: 0.005, Cd: 0.6,  // m2
    doorW: 1.1, doorH: 2.1, dP_out: 0,                   // m, m, Pa (outdoor minus corridor)
    // open doorway, from hospital measurements (Shaw & Whyte 1974; Lidwell 1977): discharge coefficient, room-air turbulence
    // velocity, and the ratio of the top-to-bottom temperature difference in the doorway to the mid-height difference between
    // the rooms; `coherent` switches Lidwell's correction for an unmixed stream at large net flows
    Cd_door: 0.65, uTurb: 0.08, stratFac: 1.5, coherent: true,   // -, m/s, -, -
    // door movement: shares of the volume swept by the leaf that cross the doorway while it opens and while it closes
    // (Saarinen et al. 2015), air dragged along by a person walking through (Kalliomaki et al. 2016)
    swingFrac: 0.21, swingClose: 0.17, passVol: 0.3,     // -, -, m3
    // filtration
    prefilter: 'merv8', finalfilter: 'merv14', hepaOn: false, Q_hepa: 510, // m3/h
    // patient source
    qGen: 12.7, dq: 2.0, rhoq: 1000, lamInact: 0,        // quanta/h, µm, kg/m3, 1/h
    // exposure
    pBreath: 1.2, respOn: true, APF: 10,                 // m3/h
    // occupants and indoor sources
    nR: 2, nC: 1, gCO2: 18, qLat: 45,                    // persons, L/h/person, W of latent heat per person
    Np05: 1.0e6,                                         // particles >=0.5 µm per min per person
    // temperatures are set points: the room is taken to hold Tset_R (no heat balance); the coil and the humidifier set the supply moisture
    Tset_R: 23, T_C: 21, T_coil: 12.8, RH_coil: 0.95, humidifier: false, RH_hum: 0.30,
    // outdoor
    alt: 37, T_out: 6.8, RH_out: 0.78, pm25: 15.3, pm10: 35.8, co2_out: 430,
    // aerosol model
    rhoP: 1500, mmdF: 0.32, gsdF: 2.16, mmdC: 5.7, gsdC: 2.21,
    depModel: 'measured', depFac: 1                      // 'none' | 'gravity' | 'measured'; multiplier on the measured rates
  };
  // Measured deposition loss rates, 1/h, in an occupied, furnished townhouse with the air handler off (Howard-Reed et al. 2003).
  // Bins 0.3-0.5, 0.5-1, 1-2.5, 2.5-5 and 5-10 µm; the 0.1-0.3 µm bin has no measurement and takes the 0.3-0.5 µm value.
  var DEP_K = [0.30, 0.42, 0.78, 1.4, 2.7], MEAS_DEP = [DEP_K[0]].concat(DEP_K);
  // The same rates at the geometric centres of the measured bins, for a particle of any diameter (log-log interpolation), 1/s.
  var DEP_D = [0.3873, 0.7071, 1.5811, 3.5355, 7.0711];
  function measDep(dUm) {
    var n = DEP_D.length, i;
    if (dUm <= DEP_D[0]) return DEP_K[0] / 3600;
    if (dUm >= DEP_D[n - 1]) return DEP_K[n - 1] / 3600;
    for (i = 1; i < n; i++) if (dUm <= DEP_D[i]) break;
    var f = Math.log(dUm / DEP_D[i - 1]) / Math.log(DEP_D[i] / DEP_D[i - 1]);
    return DEP_K[i - 1] * Math.pow(DEP_K[i] / DEP_K[i - 1], f) / 3600;
  }
  // Total leakage area of the room by how tightly it is built, m2. From the flow offsets that eight isolation rooms needed
  // to hold 2.5 Pa (Geeslin et al. 2008) and the CDC guideline's 0.5 ft2; converted with Cd = 0.6 and 1.2 kg/m3.
  var LEAKS = {
    tight:  { label: 'Tight room, solid ceiling', A: 0.0200 },
    cdc:    { label: 'CDC assumption', A: 0.0465 },
    sealed: { label: 'Suspended ceiling, sealed afterwards', A: 0.0600 },
    leaky:  { label: 'Suspended ceiling', A: 0.1000 }
  };
  var LEAK_SPLIT = [0.027 / 0.0465, 0.0145 / 0.0465, 0.005 / 0.0465];   // door gap, interior walls, facade
  function leakTotal(p) { return p.A_door_closed + p.A_env_int + p.A_env_ext; }
  // Rescale the three leakage paths to a total area, keeping their present shares (the default shares if all are zero).
  function setLeak(p, Atot) {
    var t = leakTotal(p), sh = t > 0 ? [p.A_door_closed / t, p.A_env_int / t, p.A_env_ext / t] : LEAK_SPLIT;
    p.A_door_closed = sh[0] * Atot; p.A_env_int = sh[1] * Atot; p.A_env_ext = sh[2] * Atot;
    return p;
  }
  function defaults() { return Object.assign({}, DEFAULTS); }
  // Total leakage area (m2) with which the room as set shows the pressure difference dP (Pa) at an offset q (m3/h) of exhaust
  // over supply; y gives the air states. Found with the model itself, so that the entered point is reproduced exactly
  // whatever the temperatures. NaN when no area between 0.1 cm2 and 1 m2 does it.
  function leakFromPoint(p, q, dP, y) {
    var pp = Object.assign({}, p, { Qe_R: p.Qs_R + q }), C = { fanOn: true, doorOpen: false, sourceOn: false }, lo = 1e-5, hi = 1, i, mid;
    function dpAt(A) { var P = prepare(setLeak(pp, A)); return Math.abs(flows(P, C, y || blankState(P)).dPRC); }
    if (!(q > 0) || !(dP > 0) || !(dpAt(lo) > dP) || !(dpAt(hi) < dP)) return NaN;
    for (i = 0; i < 50; i++) { mid = Math.sqrt(lo * hi); if (dpAt(mid) > dP) lo = mid; else hi = mid; }
    return Math.sqrt(lo * hi);
  }
  function applyCity(p, cityKey, seasonKey) {
    var c = CITIES[cityKey]; if (!c) return p;
    var s = c.seasons[seasonKey] || c.seasons.cold;
    p.alt = c.alt; p.pm25 = c.pm25; p.pm10 = c.pm10; p.T_out = s.T; p.RH_out = s.RH;
    return p;
  }

  /* ---------- particle size model ---------- */
  // Occupant emission: cumulative number N(>=d) ∝ d^a fitted to 2.13e6 (>=0.5 µm) and 3.32e5 (>=5 µm) per min.
  var OCC_EXP = Math.log(332000 / 2130000) / Math.log(5 / 0.5);
  function occFrac(lo, hi) { return Math.pow(lo / 0.5, OCC_EXP) - Math.pow(hi / 0.5, OCC_EXP); }

  function binModel(p) {
    var d = [], mp = [], fM = [];
    var fineTot = lognFrac(BINS[0][0], 2.5, p.mmdF, p.gsdF), coarseTot = lognFrac(2.5, 10, p.mmdC, p.gsdC);
    for (var i = 0; i < NB; i++) {
      var fine = i < 4, mmd = fine ? p.mmdF : p.mmdC, gsd = fine ? p.gsdF : p.gsdC;
      var mf = lognFrac(BINS[i][0], BINS[i][1], mmd, gsd);
      var ic = lognInvCube(BINS[i][0], BINS[i][1], mmd, gsd);
      var dEq = Math.pow(ic / mf, -1 / 3);                 // µm, diameter of the mean-mass particle of the bin
      d.push(dEq * 1e-6);
      mp.push(Math.PI / 6 * p.rhoP * Math.pow(dEq * 1e-6, 3)); // kg per particle
      fM.push(mf / (fine ? fineTot : coarseTot));
    }
    return { d: d, mp: mp, fM: fM };
  }

  /* ---------- derived parameter set ---------- */
  function prepare(p) {
    var P = {}; for (var k in p) P[k] = p[k];
    P.pAtm = pAtm(p.alt);
    P.wO = wFromRH(p.T_out, p.RH_out, P.pAtm);
    P.rhoO = rhoAir(p.T_out, P.wO, P.pAtm);
    var sz = binModel(p);
    P.dBin = sz.d; P.mpBin = sz.mp; P.fMBin = sz.fM;
    P.xOut = new Float64Array(NSP);   // outdoor mixing ratios (per kg of air)
    P.pen = new Float64Array(NSP);    // AHU filter penetration (two banks in series)
    P.depR = new Float64Array(NSP); P.depC = new Float64Array(NSP); // deposition loss rates, 1/s
    P.lamIn = new Float64Array(NSP);  // biological inactivation, 1/s
    P.etaH = new Float64Array(NSP);   // portable HEPA single-pass efficiency
    P.srcR = new Float64Array(NSP); P.srcC = new Float64Array(NSP); // sources, amount per second
    var TkR = p.Tset_R + 273.15, TkC = p.T_C + 273.15, dep = p.depModel === 'none' ? 0 : 1;
    var meas = p.depModel === 'measured', dF = p.depFac >= 0 ? p.depFac : 1;
    // quanta carried on droplet nuclei of diameter dq
    P.pen[SQ] = (1 - filterEff(p.prefilter, p.dq)) * (1 - filterEff(p.finalfilter, p.dq));
    P.depR[SQ] = dep * vSettle(p.dq * 1e-6, p.rhoq, TkR, P.pAtm) / p.H_R;
    P.depC[SQ] = dep * vSettle(p.dq * 1e-6, p.rhoq, TkC, P.pAtm) / p.H_C;
    if (meas) { P.depR[SQ] = Math.max(P.depR[SQ], dF * measDep(p.dq)); P.depC[SQ] = Math.max(P.depC[SQ], dF * measDep(p.dq)); }
    P.lamIn[SQ] = p.lamInact / 3600;
    P.etaH[SQ] = 0.9997;
    // particle bins
    var Mf = p.pm25 * 1e-9, Mc = Math.max(p.pm10 - p.pm25, 0) * 1e-9; // kg/m3 of outdoor air
    for (var i = 0; i < NB; i++) {
      var dUm = P.dBin[i] * 1e6, s = SN + i;
      P.xOut[s] = ((i < 4 ? Mf : Mc) * P.fMBin[i] / P.mpBin[i]) / P.rhoO;       // particles per kg of air
      P.pen[s] = (1 - filterEff(p.prefilter, dUm)) * (1 - filterEff(p.finalfilter, dUm));
      P.depR[s] = dep * vSettle(P.dBin[i], p.rhoP, TkR, P.pAtm) / p.H_R;
      P.depC[s] = dep * vSettle(P.dBin[i], p.rhoP, TkC, P.pAtm) / p.H_C;
      if (meas) { P.depR[s] = Math.max(P.depR[s], dF * MEAS_DEP[i] / 3600); P.depC[s] = Math.max(P.depC[s], dF * MEAS_DEP[i] / 3600); }
      P.etaH[s] = 0.9997;
      var perPerson = BINS[i][0] >= 0.3 ? p.Np05 * occFrac(BINS[i][0], BINS[i][1]) / 60 : 0; // particles per s per person
      P.srcR[s] = p.nR * perPerson; P.srcC[s] = p.nC * perPerson;
    }
    // gases
    P.xOut[SCO2] = p.co2_out * 1e-6; P.pen[SCO2] = 1;
    // CO2: the per-person rate is a volume flow at 273.15 K and 101.325 kPa (Persily & de Jonge 2017); keep it as mol/s
    P.nCO2R = p.nR * p.gCO2 / 1000 / 3600 * P0 / (R_U * T_STD);
    P.nCO2C = p.nC * p.gCO2 / 1000 / 3600 * P0 / (R_U * T_STD);
    // flows in m3/s
    P.QsR = p.Qs_R / 3600; P.QeR = p.Qe_R / 3600; P.QsC = p.ACH_C * p.V_C / 3600; P.Qh = p.hepaOn ? p.Q_hepa / 3600 : 0;
    P.QsA = p.Qs_A / 3600; P.QeA = p.Qe_A / 3600;
    P.depA = P.depC;                         // the anteroom is as high and as warm as the corridor
    P.qS = p.qGen / 3600;                    // quanta per s
    P.pB = p.pBreath / 3600;                 // m3/s
    return P;
  }

  /* ---------- airflow network ---------- */
  // Two-way flow through a tall vertical opening with a linear pressure-difference profile
  // dP(z) = dP0 - b z (corridor minus room; b in Pa/m). Returns mass flows into (+) and out of the room.
  function tallOpening(dP0, b, rhoC, rhoR, W, H, Cd) {
    var res = { mIn: 0, mOut: 0, zn: null };
    if (!(W > 0) || !(H > 0)) return res;
    var pH = dP0 - b * H;
    function seg(pa, pb, len) {
      var sgn = pa !== 0 ? (pa > 0 ? 1 : -1) : (pb > 0 ? 1 : (pb < 0 ? -1 : 0));
      if (sgn === 0 || len <= 0) return 0;
      var rho = sgn > 0 ? rhoC : rhoR, A = Math.abs(pa), B = Math.abs(pb), integral;
      if (Math.abs(A - B) <= 1e-12 * Math.max(A, B)) integral = len * Math.sqrt(A);
      else integral = len * (2 / 3) * (Math.pow(A, 1.5) - Math.pow(B, 1.5)) / (A - B);
      return sgn * rho * Cd * W * Math.sqrt(2 / rho) * integral;
    }
    function add(m) { if (m >= 0) res.mIn += m; else res.mOut -= m; }
    if (dP0 * pH >= 0) { add(seg(dP0, pH, H)); return res; }
    var zn = dP0 / b; res.zn = zn;
    add(seg(dP0, 0, zn)); add(seg(0, pH, H - zn));
    return res;
  }

  // Lidwell (1977), Fig. 7: how far an unmixed ("coherent") stream has developed, 0..1, against x = T dP / (rho g H) in K,
  // where dP is the pressure excess at mid-door height. Read off the published curve so that the row "pressure summation,
  // coherent outflow" of his Table 1 is reproduced within 0.012 m/s (0.961 against 0.95 at 10 °C is the largest gap).
  var COH_X = [0, 0.34, 0.59, 0.84, 1.00, 1.13, 1.26, 1.50, 1.71, 1.88, 2.23, 2.53, 2.83, 3.13, 3.43, 3.72, 4.02, 4.32, 4.62, 4.92, 5.22, 5.80];
  var COH_B = [1, 1.004, 1.015, 1.030, 1.045, 1.070, 1.115, 1.200, 1.262, 1.314, 1.427, 1.511, 1.575, 1.637, 1.682, 1.718, 1.746, 1.769, 1.784, 1.793, 1.796, 1.7994];
  function cohS(x) {
    var n = COH_X.length, i;
    if (!(x > 0)) return 0;
    if (x >= COH_X[n - 1]) return 1;
    for (i = 1; i < n; i++) if (x <= COH_X[i]) break;
    var bta = COH_B[i - 1] + (COH_B[i] - COH_B[i - 1]) * (x - COH_X[i - 1]) / (COH_X[i] - COH_X[i - 1]);
    return (bta - 1) / (COH_B[n - 1] - 1);
  }
  // Open doorway (Lidwell 1977). dPm: corridor minus room at mid-door height, Pa.
  //  - kap scales the density difference: the temperature difference between top and bottom of the doorway is larger than
  //    the one between the rooms at mid height;
  //  - room-air turbulence adds a head pT on one half of the width and subtracts it on the other ("pressure summation"),
  //    so air is exchanged even with no temperature difference and no net flow;
  //  - the stream pushed by the pressure excess is multiplied by beta once it stops mixing with the air it enters. Its limit is
  //    3/2 for the cooler stream and 3/2 (hRecv/H)^0.5 for the warmer one, hRecv being the ceiling height of the space it enters.
  //    hR, hC: ceiling heights of room and corridor; zero switches this correction off. Tm: mean absolute temperature, K.
  function openDoor(dPm, rhoC, rhoR, W, H, Cd, pT, kap, hR, hC, Tm) {
    var bD = kap * (rhoC - rhoR) * G, dP0 = dPm + bD * H / 2, res;
    if (pT > 0) {
      var a = tallOpening(dP0 + pT, bD, rhoC, rhoR, W / 2, H, Cd), c = tallOpening(dP0 - pT, bD, rhoC, rhoR, W / 2, H, Cd);
      res = { mIn: a.mIn + c.mIn, mOut: a.mOut + c.mOut };
    } else res = tallOpening(dP0, bD, rhoC, rhoR, W, H, Cd);
    var zn = bD !== 0 ? dP0 / bD : null;
    res.zn = (zn !== null && zn > 0 && zn < H) ? zn : null;
    res.beta = 1;
    if (hR > 0 && hC > 0 && dPm !== 0) {
      var x = Tm * Math.min(Math.abs(dPm), Math.abs(bD) * H / 2 + pT) / (G * 0.5 * (rhoC + rhoR) * H), sx = cohS(x);
      if (sx > 0) {
        var warm = dPm > 0 ? rhoC < rhoR : rhoR < rhoC, hRecv = dPm > 0 ? hR : hC;
        res.beta = 1 + (1.5 * (warm && hRecv > H ? Math.sqrt(hRecv / H) : 1) - 1) * sx;
        if (dPm > 0) res.mIn *= res.beta; else res.mOut *= res.beta;
      }
    }
    return res;
  }
  function turbHead(uT, Cd, rhoC, rhoR) { return (uT > 0 && Cd > 0) ? 0.25 * (rhoC + rhoR) * (uT / Cd) * (uT / Cd) : 0; }
  function orifice(dP, rhoPos, rhoNeg, A, Cd) {
    if (!(A > 0) || dP === 0) return 0;
    var rho = dP > 0 ? rhoPos : rhoNeg;
    return (dP > 0 ? 1 : -1) * rho * Cd * A * Math.sqrt(2 * Math.abs(dP) / rho);
  }

  // Brent's method for a bracketed root (fa and fb of opposite sign).
  var _lastRoot = 0;
  function brent(f, a, b, fa, fb, tol) {
    if (fa === 0) return a; if (fb === 0) return b;
    var c = a, fc = fa, d = b - a, e = d, i, p, q, r, s, tol1, xm, m1, m2;
    for (i = 0; i < 200; i++) {
      if ((fb > 0 && fc > 0) || (fb < 0 && fc < 0)) { c = a; fc = fa; d = b - a; e = d; }
      if (Math.abs(fc) < Math.abs(fb)) { a = b; b = c; c = a; fa = fb; fb = fc; fc = fa; }
      tol1 = 2 * 2.220446049250313e-16 * Math.abs(b) + 0.5 * tol; xm = 0.5 * (c - b);
      if (Math.abs(xm) <= tol1 || fb === 0) return b;
      if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
        s = fb / fa;
        if (a === c) { p = 2 * xm * s; q = 1 - s; }
        else { q = fa / fc; r = fb / fc; p = s * (2 * xm * q * (q - r) - (b - a) * (r - 1)); q = (q - 1) * (r - 1) * (s - 1); }
        if (p > 0) q = -q; p = Math.abs(p);
        m1 = 3 * xm * q - Math.abs(tol1 * q); m2 = Math.abs(e * q);
        if (2 * p < (m1 < m2 ? m1 : m2)) { e = d; d = p / q; } else { d = xm; e = d; }
      } else { d = xm; e = d; }
      a = b; fa = fb;
      if (Math.abs(d) > tol1) b += d; else b += (xm >= 0 ? tol1 : -tol1);
      fb = f(b);
    }
    return b;
  }

  // Root of an increasing function near a first guess g: widen the bracket step by step, then Brent.
  function rootNear(f, g, tol) {
    var w = Math.max(1e-3, 0.5 * Math.abs(g)), lo = g - w, hi = g + w, flo = f(lo), fhi = f(hi), n = 0;
    while (flo > 0 && n++ < 80) { hi = lo; fhi = flo; w *= 4; lo -= w; flo = f(lo); }
    n = 0;
    while (fhi < 0 && n++ < 80) { lo = hi; flo = fhi; w *= 4; hi += w; fhi = f(hi); }
    return brent(f, lo, hi, flo, fhi, tol);
  }
  // What both layouts share once the door and leak flows are known: mixing factor, corridor balance, air masses.
  function closeFlows(P, F) {
    // imperfect mixing: of all the air entering the room, the share 1 - 1/K leaves again without diluting the room air, by
    // every outlet in proportion to its flow. The effective air change rate is then the nominal one divided by K whatever
    // the outlet, and the air that leaves is a mixture of room air and of this bypassing air (see deriv). The clean air of
    // a portable unit is subject to the same factor.
    F.fMix = 1 / (P.K_mix > 1 ? P.K_mix : 1); F.mIn = F.mS + F.mAR + F.mCR + F.mOR;
    F.mSe = F.mS * F.fMix; F.mARe = F.mAR * F.fMix; F.mCRe = F.mCR * F.fMix; F.mORe = F.mOR * F.fMix;
    F.mH = F.rhoR * P.Qh * F.fMix;
    // corridor
    F.mSC = F.rhoC * P.QsC;
    var mCout = F.mSC + F.mRC + F.mD2out - F.mCR - F.mD2in;
    F.mCout = mCout > 0 ? mCout : 0; F.mMk = mCout < 0 ? -mCout : 0;
    F.MR = F.rhoR * P.V_R; F.MC = F.rhoC * P.V_C;
    return F;
  }

  // Solve the room pressure from its mass balance. y supplies the humidity ratios.
  function flows(P, C, y) {
    if (P.anteroom) return flowsAnte(P, C, y);
    var p = P.pAtm, TR = P.Tset_R, wR = y[IWR], wC = y[IWC];
    var rhoR = rhoAir(TR, wR, p), rhoC = rhoAir(P.T_C, wC, p), rhoO = P.rhoO;
    var QsR = P.QsR, QeR = C.fanOn ? P.QeR : 0;
    var mS = rhoR * QsR, mE = rhoR * QeR;
    var open = !!C.doorOpen, W = open ? P.doorW : (P.A_door_closed / P.doorH), H = P.doorH, Cd = P.Cd;
    var CdD = open ? P.Cd_door : Cd, pT = open ? turbHead(P.uTurb, CdD, rhoC, rhoR) : 0;
    var kap = open && P.stratFac > 0 ? P.stratFac : 1, hR = P.coherent === false ? 0 : P.H_R, hC = P.coherent === false ? 0 : P.H_C;
    var b = (rhoC - rhoR) * G, zm = H / 2, Tm = 0.5 * (TR + P.T_C) + 273.15;
    var hasLeak = (W > 0) || (P.A_env_int > 0) || (P.A_env_ext > 0);
    function parts(dP0) {
      var dPm = dP0 - b * zm;
      var d = open ? openDoor(dPm, rhoC, rhoR, W, H, CdD, pT, kap, hR, hC, Tm) : tallOpening(dP0, b, rhoC, rhoR, W, H, Cd);
      var mEnv = orifice(dPm, rhoC, rhoR, P.A_env_int, Cd);
      var mExt = orifice(dPm + P.dP_out, rhoO, rhoR, P.A_env_ext, Cd);
      return { d: d, mEnv: mEnv, mExt: mExt, res: mS - mE + d.mIn - d.mOut + mEnv + mExt };
    }
    var dP0 = 0, sealed = false, pr;
    function res(x) { return parts(x).res; }
    if (!hasLeak) {
      sealed = Math.abs(mS - mE) > 1e-9 * Math.max(mS, mE, 1e-9);
      pr = parts(0);
    } else {
      // around the previous solution (the residual increases monotonically with dP0)
      dP0 = rootNear(res, isFinite(_lastRoot) ? _lastRoot : 0, 1e-13);
      _lastRoot = dP0;
      pr = parts(dP0);
    }
    var F = { sealed: sealed, noLeak: !hasLeak, rhoR: rhoR, rhoC: rhoC, rhoO: rhoO };
    F.buoy = Math.abs(kap * b) * H / 2; F.pT = pT;  // Pa: buoyancy head over half the door height, turbulence head
    F.dPRC = hasLeak ? -(dP0 - b * zm) : 0;        // room minus corridor at mid-door height, Pa (undefined without a leak path)
    F.mS = mS; F.mE = mE;
    F.mDin = pr.d.mIn; F.mDout = pr.d.mOut;        // door: corridor->room, room->corridor
    F.mEnvIn = pr.mEnv > 0 ? pr.mEnv : 0; F.mEnvOut = pr.mEnv < 0 ? -pr.mEnv : 0;
    F.mOR = pr.mExt > 0 ? pr.mExt : 0; F.mRO = pr.mExt < 0 ? -pr.mExt : 0;
    F.mCR = F.mDin + F.mEnvIn; F.mRC = F.mDout + F.mEnvOut;
    F.residual = pr.res;
    F.ante = false; F.mAR = 0; F.mRA = 0; F.mSA = 0; F.mD2in = 0; F.mD2out = 0;   // no anteroom
    return closeFlows(P, F);
  }

  // The same with an anteroom between room and corridor: two pressures from two mass balances. The room door now opens
  // onto the anteroom and the anteroom's second door onto the corridor; the wall and facade leaks of the room stay where
  // they were. The room balance is solved inside the anteroom balance; both residuals increase with their pressure.
  var _lastRootA = 0;
  function flowsAnte(P, C, y) {
    var p = P.pAtm, rhoR = rhoAir(P.Tset_R, y[IWR], p), rhoC = rhoAir(P.T_C, y[IWC], p), rhoA = rhoAir(P.T_C, y[IWA], p), rhoO = P.rhoO;
    var mS = rhoR * P.QsR, mE = rhoR * (C.fanOn ? P.QeR : 0), mSA = rhoA * P.QsA, mEA = rhoA * (C.fanOn ? P.QeA : 0);
    var H = P.doorH, zm = H / 2, Cd = P.Cd, CdD = P.Cd_door, open1 = !!C.doorOpen, open2 = !!C.door2Open;
    var W1 = open1 ? P.doorW : P.A_door_closed / H, W2 = open2 ? P.doorW : P.A_door2_closed / H;
    var kap = P.stratFac > 0 ? P.stratFac : 1, hR = P.coherent === false ? 0 : P.H_R, hC = P.coherent === false ? 0 : P.H_C;
    var b1 = (rhoA - rhoR) * G, b2 = (rhoC - rhoA) * G, bRC = (rhoC - rhoR) * G;
    var pT1 = open1 ? turbHead(P.uTurb, CdD, rhoA, rhoR) : 0, pT2 = open2 ? turbHead(P.uTurb, CdD, rhoC, rhoA) : 0;
    var Tm1 = 0.5 * (P.Tset_R + P.T_C) + 273.15, Tm2 = P.T_C + 273.15;
    // x: pressure beyond the door minus pressure on the near side (room for door 1, anteroom for door 2), at floor level
    function door1(x) { return open1 ? openDoor(x - b1 * zm, rhoA, rhoR, W1, H, CdD, pT1, kap, hR, hC, Tm1) : tallOpening(x, b1, rhoA, rhoR, W1, H, Cd); }
    function door2(x) { return open2 ? openDoor(x - b2 * zm, rhoC, rhoA, W2, H, CdD, pT2, kap, hC, hC, Tm2) : tallOpening(x, b2, rhoC, rhoA, W2, H, Cd); }
    // uR, uA: corridor pressure minus the pressure of room and of anteroom, at floor level
    function room(uR, uA) {
      var d = door1(uR - uA), dPm = uR - bRC * zm;
      var mEnv = orifice(dPm, rhoC, rhoR, P.A_env_int, Cd), mExt = orifice(dPm + P.dP_out, rhoO, rhoR, P.A_env_ext, Cd);
      return { d: d, mEnv: mEnv, mExt: mExt, res: mS - mE + d.mIn - d.mOut + mEnv + mExt };
    }
    function roomAt(uA) { var x = rootNear(function (u) { return room(u, uA).res; }, isFinite(_lastRoot) ? _lastRoot : 0, 1e-13); _lastRoot = x; return x; }
    function anteRes(uA) { var r = room(roomAt(uA), uA), d = door2(uA); return mSA - mEA + d.mIn - d.mOut - (r.d.mIn - r.d.mOut); }
    // which spaces have a path to the corridor, whose pressure is the reference
    var link1 = W1 > 0, link2 = W2 > 0, env = P.A_env_int > 0 || P.A_env_ext > 0;
    var roomRef = env || (link1 && link2), anteRef = link2 || (link1 && env);
    var uR = 0, uA = 0, gA = isFinite(_lastRootA) ? _lastRootA : 0, tiny = 1e-9 * Math.max(mS, mE, mSA, mEA, 1e-9);
    if (link1 && anteRef) { uA = rootNear(anteRes, gA, 1e-13); uR = roomAt(uA); _lastRootA = uA; }
    else if (link1) uR = roomAt(0);          // room and anteroom closed off together: only their difference is defined
    else {                                   // no path between them: each stands alone
      if (env) uR = roomAt(0);
      if (link2) { uA = rootNear(function (u) { var d = door2(u); return mSA - mEA + d.mIn - d.mOut; }, gA, 1e-13); _lastRootA = uA; }
    }
    var pr = room(uR, uA), d2 = door2(uA);
    var F = { ante: true, noLeak: !roomRef, noLeakA: !anteRef, rhoR: rhoR, rhoC: rhoC, rhoA: rhoA, rhoO: rhoO };
    F.residual = pr.res; F.residualA = mSA - mEA + d2.mIn - d2.mOut - (pr.d.mIn - pr.d.mOut);
    // a space without a path to the corridor whose fans do not balance has no solution
    F.sealed = !roomRef && Math.abs(link1 ? F.residualA : F.residual) > tiny;
    F.sealedA = !anteRef && Math.abs(F.residualA) > tiny;
    F.buoy = Math.abs((open1 ? kap : 1) * b1) * H / 2; F.pT = pT1;   // Pa, at the room door
    F.buoy2 = Math.abs((open2 ? kap : 1) * b2) * H / 2; F.pT2 = pT2; // Pa, at the corridor door
    // pressure differences at mid-door height, Pa; zero where the pressure is not defined
    F.dPRC = roomRef ? -(uR - bRC * zm) : 0;                       // room minus corridor
    F.dPAC = anteRef ? -(uA - b2 * zm) : 0;                        // anteroom minus corridor
    F.noRA = !link1 && !(roomRef && anteRef);
    F.dPRA = F.noRA ? 0 : -(uR - uA - b1 * zm);                    // room minus anteroom
    F.mS = mS; F.mE = mE; F.mSA = mSA; F.mEA = mEA;
    F.mDin = pr.d.mIn; F.mDout = pr.d.mOut;        // room door: anteroom->room, room->anteroom
    F.mAR = F.mDin; F.mRA = F.mDout;
    F.mD2in = d2.mIn; F.mD2out = d2.mOut;          // corridor door: corridor->anteroom, anteroom->corridor
    F.mEnvIn = pr.mEnv > 0 ? pr.mEnv : 0; F.mEnvOut = pr.mEnv < 0 ? -pr.mEnv : 0;
    F.mOR = pr.mExt > 0 ? pr.mExt : 0; F.mRO = pr.mExt < 0 ? -pr.mExt : 0;
    F.mCR = F.mEnvIn; F.mRC = F.mEnvOut;           // corridor <-> room directly: the wall leaks only
    F.MA = rhoA * P.V_A;
    return closeFlows(P, F);
  }

  // Humidity ratio of the supply air: outdoor air mixed with return air, dried at the coil, moistened by the humidifier.
  function supplyState(P, y) {
    var wC = y[IWC], f = P.fOA;
    var wMix = f * P.wO + (1 - f) * wC, Tmix = f * P.T_out + (1 - f) * P.T_C, wS = wMix;
    if (Tmix > P.T_coil) { var wCoil = wFromRH(P.T_coil, P.RH_coil, P.pAtm); if (wS > wCoil) wS = wCoil; }
    if (P.humidifier) { var wH = wFromRH(P.Tset_R, P.RH_hum, P.pAtm); if (wS < wH) wS = wH; }
    return wS;
  }

  /* ---------- time derivatives (flows frozen over the step) ---------- */
  // The anteroom terms (mAR, mRA, mSA, mD2in, mD2out) are zero without one. Nobody stays in the anteroom: it has no source.
  function deriv(P, C, F, wS, y, dy) {
    var f = P.fOA, bypass = 1 - F.fMix, k, xR, xC, xA, xSup, xLv, src;
    for (k = 0; k < NSP; k++) {
      xR = y[IR + k]; xC = y[IC + k]; xA = y[IA + k];
      xSup = P.pen[k] * (f * P.xOut[k] + (1 - f) * xC);
      src = P.srcR[k];
      if (k === SQ) src = C.sourceOn ? P.qS : 0;
      dy[IR + k] = (F.mSe * (xSup - xR) + F.mARe * (xA - xR) + F.mCRe * (xC - xR) + F.mORe * (P.xOut[k] - xR) - F.mH * P.etaH[k] * xR + src) / F.MR -
        (P.depR[k] + P.lamIn[k]) * xR;
      // air leaving the room: room air, plus the bypassing share of whatever entered (flow-weighted)
      xLv = F.mIn > 0 ? F.fMix * xR + bypass * (F.mS * xSup + F.mAR * xA + F.mCR * xC + F.mOR * P.xOut[k]) / F.mIn : xR;
      dy[IC + k] = ((F.mSC + F.mMk) * (xSup - xC) + F.mRC * (xLv - xC) + F.mD2out * (xA - xC) + P.srcC[k]) / F.MC - (P.depC[k] + P.lamIn[k]) * xC;
      dy[IA + k] = F.ante ? (F.mSA * (xSup - xA) + F.mRA * (xLv - xA) + F.mD2in * (xC - xA)) / F.MA - (P.depA[k] + P.lamIn[k]) * xA : 0;
    }
    // CO2 is carried as a mole fraction; a molar source n adds n R T / (p V) per second at the zone's temperature and pressure
    var wR = y[IWR], wC = y[IWC], wA = y[IWA];
    dy[IR + SCO2] += P.nCO2R * R_U * (P.Tset_R + 273.15) / (P.pAtm * P.V_R);
    dy[IC + SCO2] += P.nCO2C * R_U * (P.T_C + 273.15) / (P.pAtm * P.V_C);
    if (P.fixMoisture) { dy[IWR] = 0; dy[IWC] = 0; dy[IWA] = 0; }
    else {
      dy[IWR] = (F.mSe * (wS - wR) + F.mARe * (wA - wR) + F.mCRe * (wC - wR) + F.mORe * (P.wO - wR) + P.nR * P.qLat / HFG) / F.MR;
      var wLv = F.mIn > 0 ? F.fMix * wR + bypass * (F.mS * wS + F.mAR * wA + F.mCR * wC + F.mOR * P.wO) / F.mIn : wR;
      dy[IWC] = ((F.mSC + F.mMk) * (wS - wC) + F.mRC * (wLv - wC) + F.mD2out * (wA - wC) + P.nC * P.qLat / HFG) / F.MC;
      dy[IWA] = F.ante ? (F.mSA * (wS - wA) + F.mRA * (wLv - wA) + F.mD2in * (wC - wA)) / F.MA : 0;
    }
    dy[IDR] = P.pB * F.rhoR * y[IR + SQ];   // inhaled quanta per s, unprotected person in the room
    dy[IDC] = P.pB * F.rhoC * y[IC + SQ];
  }

  var _k1 = new Float64Array(NY), _k2 = new Float64Array(NY), _k3 = new Float64Array(NY), _k4 = new Float64Array(NY), _t = new Float64Array(NY);
  // One RK4 step of length dt (s). Returns the flow solution used for the step; F0 hands one in to save solving it again.
  function step(P, C, y, dt, F0) {
    var F = F0 || flows(P, C, y), S = supplyState(P, y), i;   // S: humidity ratio of the supply air
    deriv(P, C, F, S, y, _k1);
    for (i = 0; i < NY; i++) _t[i] = y[i] + 0.5 * dt * _k1[i];
    deriv(P, C, F, S, _t, _k2);
    for (i = 0; i < NY; i++) _t[i] = y[i] + 0.5 * dt * _k2[i];
    deriv(P, C, F, S, _t, _k3);
    for (i = 0; i < NY; i++) _t[i] = y[i] + dt * _k3[i];
    deriv(P, C, F, S, _t, _k4);
    for (i = 0; i < NY; i++) y[i] += dt * (_k1[i] + 2 * _k2[i] + 2 * _k3[i] + _k4[i]) / 6;
    return F;
  }

  // One door movement; C holds the state after it. Returns the volume exchanged each way, m3: a share of the volume the leaf
  // sweeps, plus, on opening, the air dragged along by whoever walks through. Species and moisture are mixed;
  // totals are conserved.
  function sweptVol(W, H) { return Math.PI / 4 * W * W * H; }     // quarter cylinder swept by a hinged leaf, m3
  // which: 1 the room door (the default), 2 the corridor door of the anteroom.
  function doorSwing(P, C, y, which) {
    var two = which === 2, Vs = sweptVol(P.doorW, P.doorH);
    var V = (two ? C.door2Open : C.doorOpen) ? P.swingFrac * Vs + P.passVol : P.swingClose * Vs;
    if (!(V > 0) || (two && !P.anteroom)) return 0;
    // the two spaces the leaf stands between: first species, humidity ratio, volume, temperature
    var zR = [IR, IWR, P.V_R, P.Tset_R], zC = [IC, IWC, P.V_C, P.T_C], zA = [IA, IWA, P.V_A, P.T_C];
    var z1 = two ? zA : zR, z2 = (two || !P.anteroom) ? zC : zA, k, a, b;
    var rho1 = rhoAir(z1[3], y[z1[1]], P.pAtm), rho2 = rhoAir(z2[3], y[z2[1]], P.pAtm), M1 = rho1 * z1[2], M2 = rho2 * z2[2];
    var rho = 0.5 * (rho1 + rho2), m = Math.min(rho * V, 0.5 * M1, 0.5 * M2), f1 = m / M1, f2 = m / M2;
    for (k = 0; k < NSP; k++) { a = y[z1[0] + k]; b = y[z2[0] + k]; y[z1[0] + k] = a + f1 * (b - a); y[z2[0] + k] = b + f2 * (a - b); }
    a = y[z1[1]]; b = y[z2[1]]; y[z1[1]] = a + f1 * (b - a); y[z2[1]] = b + f2 * (a - b);
    return m / rho;
  }

  function blankState(P) {
    var y = new Float64Array(NY), k;
    for (k = 0; k < NSP; k++) { y[IR + k] = P.pen[k] * P.xOut[k]; y[IC + k] = y[IR + k]; y[IA + k] = y[IR + k]; }
    y[IR + SCO2] = P.xOut[SCO2]; y[IC + SCO2] = P.xOut[SCO2]; y[IA + SCO2] = P.xOut[SCO2];
    y[IR + SQ] = 0; y[IC + SQ] = 0; y[IA + SQ] = 0;
    y[IWR] = P.wO; y[IWC] = P.wO; y[IWA] = P.wO;
    return y;
  }
  // Fastest air change among the zones, 1/s: what limits the time step.
  function airRate(F) {
    return Math.max((F.mSe + F.mAR + F.mCR + F.mOR + F.mH) / F.MR, (F.mSC + F.mMk + F.mRC + F.mD2out) / F.MC, F.ante ? (F.mSA + F.mRA + F.mD2in) / F.MA : 0);
  }
  // March to steady state for fixed controls. Exposure doses are reset to zero.
  function steady(P, C, opts) {
    opts = opts || {};
    var y = opts.y0 ? new Float64Array(opts.y0) : blankState(P), dtMax = opts.dt || 300, tMax = opts.hours ? opts.hours * 3600 : 48 * 3600;
    var prev = new Float64Array(NY), t = 0, i, n = 0, F, dt, dep = 0, worst = 0;
    for (i = 0; i < NSP; i++) { if (P.depR[i] + P.lamIn[i] > dep) dep = P.depR[i] + P.lamIn[i]; }
    while (t < tMax) {
      if (n % 30 === 0) prev.set(y);
      F = flows(P, C, y);
      dt = Math.min(dtMax, 0.8 / (airRate(F) + dep));
      step(P, C, y, dt, F); t += dt; n++;
      if (n % 30 === 29) {
        worst = 0;
        for (i = 0; i < IDR; i++) { var e = Math.abs(y[i] - prev[i]) / (Math.abs(y[i]) + 1e-30); if (e > worst) worst = e; }
        if (worst < 1e-11) break;
      }
    }
    y[IDR] = 0; y[IDC] = 0;
    y.drifting = worst > 1e-6;     // still moving after the time allowed: no steady state exists (for example CO2 with no outdoor air)
    return y;
  }

  /* ---------- outputs ---------- */
  function outputs(P, C, y, F) {
    F = F || flows(P, C, y);
    var o = { F: F };
    var h = 3600;
    o.pAtm = P.pAtm; o.rhoR = F.rhoR; o.rhoC = F.rhoC; o.rhoO = F.rhoO;
    o.dP = F.dPRC; o.sealed = F.sealed; o.noLeak = F.noLeak;
    o.QsR = F.mS / F.rhoR * h; o.QeR = F.mE / F.rhoR * h;
    o.QdoorIn = F.mDin / (F.ante ? F.rhoA : F.rhoC) * h; o.QdoorOut = F.mDout / F.rhoR * h;   // the room door
    o.QdoorNet = (F.mDin - F.mDout) / F.rhoR * h;       // + into the room, m3/h at room density
    o.QenvIn = F.mEnvIn / F.rhoC * h; o.QenvOut = F.mEnvOut / F.rhoR * h;
    o.QextIn = F.mOR / F.rhoO * h; o.QextOut = F.mRO / F.rhoR * h;
    o.QtoCorr = F.mRC / F.rhoR * h;                     // room -> corridor directly
    o.Qescape = o.QtoCorr;                              // air leaving the room or its anteroom for the corridor
    o.ante = F.ante;
    if (F.ante) {
      o.dPRA = F.dPRA; o.dPAC = F.dPAC; o.noLeakA = F.noLeakA; o.noRA = F.noRA; o.sealedA = F.sealedA; o.rhoA = F.rhoA;
      o.Qd2In = F.mD2in / F.rhoC * h; o.Qd2Out = F.mD2out / F.rhoA * h;   // the corridor door of the anteroom
      o.Qd2Net = (F.mD2in - F.mD2out) / F.rhoA * h;     // + into the anteroom
      o.QsA = F.mSA / F.rhoA * h; o.QeA = F.mEA / F.rhoA * h;
      o.achA = Math.max(o.QsA, o.QeA) / P.V_A;          // by the larger of the two mechanical flows
      o.Qescape += o.Qd2Out;
      o.cqA = y[IA + SQ] * F.rhoA; o.co2A = y[IA + SCO2] * 1e6; o.rhA = rhFromW(P.T_C, y[IWA], P.pAtm);
    }
    o.QsC = F.mSC / F.rhoC * h; o.QCout = F.mCout / F.rhoC * h; o.QCmk = F.mMk / F.rhoC * h;
    o.achExh = o.QeR / P.V_R; o.achSup = o.QsR / P.V_R; o.achOA = P.fOA * o.achSup;
    o.offset = o.QeR - o.QsR;
    // Pressure share of the force needed at the handle to open the door, N (NFPA 92 form, handle 75 mm from the edge, closer left out).
    // With an anteroom neither door carries the whole difference between room and corridor: the door with the larger one counts.
    var dpDoor = F.ante ? Math.max(Math.abs(F.dPRA), Math.abs(F.dPAC)) : Math.abs(F.dPRC);
    o.doorForce = P.doorW * P.doorW * P.doorH * dpDoor / (2 * (P.doorW - 0.075));
    // room quanta
    var lamVent = (F.mSe + F.mARe + F.mCRe + F.mORe + F.mH * P.etaH[SQ]) / F.MR;  // 1/s, dilution by the incoming air that mixes
    o.lamEff = (lamVent + P.depR[SQ] + P.lamIn[SQ]) * h;                 // 1/h, loss rate of the room taken alone
    o.t99 = clearTime(quantaMatrix(P, F));                               // min, with what the corridor returns
    o.cqR = y[IR + SQ] * F.rhoR; o.cqC = y[IC + SQ] * F.rhoC;            // quanta/m3
    var prot = P.respOn ? 1 / P.APF : 1;
    o.risk1hR = 1 - Math.exp(-P.pBreath * o.cqR * prot);
    o.risk1hRnoResp = 1 - Math.exp(-P.pBreath * o.cqR);
    o.risk1hC = 1 - Math.exp(-P.pBreath * o.cqC);
    o.doseR = y[IDR]; o.doseC = y[IDC];
    o.riskCumR = 1 - Math.exp(-y[IDR] * prot); o.riskCumC = 1 - Math.exp(-y[IDC]);
    // particles
    function part(x, base, rho) {
      var n03 = 0, n05 = 0, n5 = 0, pm25 = 0, pm10 = 0, i, c, m;
      for (i = 0; i < NB; i++) {
        c = x[base + SN + i] * rho; m = c * P.mpBin[i] * 1e9;            // #/m3, µg/m3
        if (BINS[i][0] >= 0.3) n03 += c;
        if (BINS[i][0] >= 0.5) n05 += c;
        if (BINS[i][0] >= 5.0) n5 += c;
        if (BINS[i][1] <= 2.5) pm25 += m;
        pm10 += m;
      }
      return { n03: n03, n05: n05, n5: n5, pm25: pm25, pm10: pm10 };
    }
    o.pR = part(y, IR, F.rhoR); o.pC = part(y, IC, F.rhoC); o.pO = part(P.xOut, 0, F.rhoO);
    if (F.ante) o.pA = part(y, IA, F.rhoA);
    // gases
    o.co2R = y[IR + SCO2] * 1e6; o.co2C = y[IC + SCO2] * 1e6;           // ppm
    // temperature (set points) and humidity
    o.TR = P.Tset_R; o.TC = P.T_C; o.wS = supplyState(P, y);
    o.rhR = rhFromW(P.Tset_R, y[IWR], P.pAtm); o.rhC = rhFromW(P.T_C, y[IWC], P.pAtm);
    o.wR = y[IWR]; o.wC = y[IWC];
    return o;
  }

  /* ---------- compliance against CDC (2003, upd. 2019) and ASHRAE 170-2021 ---------- */
  function compliance(P, C, o) {
    var rows = [];
    function row(id, label, value, cdc, ash, status, note) { rows.push({ id: id, label: label, value: value, cdc: cdc, ashrae: ash, status: status, note: note || '' }); }
    // Both fans hold their flow whatever the pressure, so a very tight room is given a pressure no real fan or door would stand.
    var hard = o.doorForce > DOOR_FORCE_MAX;
    row('dp', 'Pressure difference (room − corridor)', o.dP, o.ante ? 'Measured at the anteroom door' : '≤ −2.5 Pa', '≤ −2.5 Pa', o.dP <= DP_MIN ? (hard ? 'warn' : 'ok') : 'fail',
      hard ? 'Not a realistic value. At this pressure the door could not be opened by hand: the force at the handle exceeds the 133 N of NFPA 101. Real fans deliver less air against such a pressure, whereas the model keeps both flows fixed.' : '');
    if (o.ante) {
      row('dpRA', 'Pressure difference (room − anteroom)', o.dPRA, '≤ −2.5 Pa', 'Negative', o.dPRA <= DP_MIN ? 'ok' : (o.dPRA < 0 ? 'warn' : 'fail'),
        o.dPRA < 0 && o.dPRA > DP_MIN ? 'Negative, as ASHRAE 170 asks, but less than the 2.5 Pa the CDC guideline gives for this door.' : '');
      row('dpAC', 'Pressure difference (anteroom − corridor)', o.dPAC, 'Positive or negative', 'Negative', o.dPAC < 0 ? 'ok' : 'fail');
    }
    var leak = o.Qescape;
    row('dir', o.ante ? 'Air escaping from room or anteroom to the corridor' : 'Air escaping from the room to the corridor', leak, 'Airflow into the room', 'Negative', leak < 1 ? 'ok' : 'fail');
    row('ach', 'Total air changes (from the exhaust flow)', o.achExh, '≥ 12 (≥ 6 in existing rooms)', '≥ 12', o.achExh >= 12 ? 'ok' : (o.achExh >= 6 ? 'warn' : 'fail'),
      o.achExh >= 12 ? '' : (o.achExh >= 6 ? 'Below the value for new rooms; above the 6 ACH accepted for existing ones.' : ''));
    row('oa', 'Outdoor air changes', o.achOA, '≥ 2', '≥ 2', o.achOA >= 2 ? 'ok' : 'fail', 'Outdoor air fraction × supply flow ÷ room volume.');
    row('offset', 'Flow offset, exhaust − supply', o.offset, '> 212 m³/h (125 cfm)', 'No value given', o.offset > 212.4 ? 'ok' : 'fail');
    row('exh', 'All room air exhausted to the outdoors', C.fanOn ? 1 : 0, 'Yes (or HEPA)', 'Yes', C.fanOn ? 'ok' : 'fail', C.fanOn ? 'In the model the exhaust discharges directly outdoors.' : 'The exhaust fan has stopped.');
    var ff = P.finalfilter, okF = ff === 'merv14' || ff === 'merv16' || ff === 'hepa';
    row('filter', 'Final supply filter', ff, '≥ 90% (dust spot)', '≥ MERV 14', okF ? 'ok' : 'fail');
    row('temp', 'Room temperature', o.TR, 'Capable of 24 °C', '21–24 °C', (o.TR >= 20.95 && o.TR <= 24.05) ? 'ok' : 'fail');
    row('rh', 'Room relative humidity', o.rhR * 100, '30–60% (general comfort range)', '≤ 60%', o.rhR > 0.605 ? 'fail' : (o.rhR < 0.295 ? 'warn' : 'ok'),
      o.rhR < 0.295 ? 'Within the ASHRAE 170 upper limit but below the CDC comfort range.' : '');
    if (o.ante) row('achA', 'Air changes of the anteroom', o.achA, '≥ 10', '≥ 10', o.achA >= 10 ? 'ok' : 'fail', 'By the larger of its supply and exhaust flows.');
    // value: 0 closed, 1 the room door open, 2 the corridor door of the anteroom, 3 both
    var doors = (C.doorOpen ? 1 : 0) + (o.ante && C.door2Open ? 2 : 0);
    row('door', o.ante ? 'Doors of room and anteroom' : 'Room door', doors, o.ante ? 'Self-closing doors' : 'Self-closing door', 'Negative pressure to be maintained', doors ? 'fail' : 'ok');
    return rows;
  }

  /* ---------- verification ---------- */
  function testParams(over) {
    var p = defaults(), k;
    p.A_door_closed = 0; p.A_env_int = 0; p.A_env_ext = 0; p.depModel = 'none'; p.lamInact = 0; p.K_mix = 1; p.hepaOn = false;
    p.uTurb = 0; p.Cd_door = p.Cd; p.stratFac = 1; p.coherent = false; p.swingFrac = 0; p.swingClose = 0; p.passVol = 0; p.depFac = 1;
    p.alt = 0; p.T_out = 20; p.RH_out = 0.5; p.Tset_R = 20; p.T_C = 20; p.fOA = 1;
    for (k in (over || {})) p[k] = over[k];
    return p;
  }
  function isoState(P, w) { var y = new Float64Array(NY); y[IWR] = w; y[IWC] = w; y[IWA] = w; return y; }

  // Exponential decay with balanced ventilation and a sealed door (the on-page "Model test").
  function decayTest(ach, minutes) {
    var dt = 1;
    var p = testParams(); p.Qs_R = ach * p.V_R; p.Qe_R = ach * p.V_R;
    var P = prepare(p); P.fixMoisture = true;
    var C = { fanOn: true, doorOpen: false, sourceOn: false };
    var y = isoState(P, wFromRH(20, 0.5, P.pAtm));
    var F0 = flows(P, C, y);
    y[IR + SQ] = 1 / F0.rhoR;                 // start at 1 unit per m3
    var t = [], sim = [], exp = [], maxErr = 0, n = Math.round(minutes * 60 / dt), every = Math.max(1, Math.round(15 / dt));
    var t99 = null, t999 = null, prevC = 1, prevT = 0;
    for (var i = 0; i <= n; i++) {
      var tt = i * dt, c = y[IR + SQ] * F0.rhoR, e = Math.exp(-ach * tt / 3600);
      if (Math.abs(c - e) > maxErr) maxErr = Math.abs(c - e);
      if (i % every === 0) { t.push(tt / 60); sim.push(c); exp.push(e); }
      if (t99 === null && c <= 0.01) t99 = (prevT + (tt - prevT) * Math.log(prevC / 0.01) / Math.log(prevC / c)) / 60;
      if (t999 === null && c <= 0.001) t999 = (prevT + (tt - prevT) * Math.log(prevC / 0.001) / Math.log(prevC / c)) / 60;
      prevC = c; prevT = tt;
      if (i < n) step(P, C, y, dt);
    }
    var t99exp = Math.log(100) / ach * 60;
    return { t: t, sim: sim, exp: exp, maxErr: maxErr, t99: t99, t999: t999, t99exp: t99exp, t999exp: Math.log(1000) / ach * 60,
      pass: maxErr < DECAY_TOL && t99 !== null && Math.abs(t99 - t99exp) <= 1e-4 * t99exp };
  }
  var DECAY_TOL = 1e-6;     // largest deviation of C/C0 from the exponential that the decay test allows
  // The decay test at each air change rate of CDC Table B.1, beside the guideline's whole minutes.
  function b1Table() {
    return Object.keys(CDC_B1).map(Number).sort(function (a, b) { return a - b; }).map(function (ach) {
      var d = decayTest(ach, Math.ceil(Math.log(1000) / ach * 60 * 1.1) + 2), c = CDC_B1[ach];
      return { ach: ach, t99: d.t99, t999: d.t999, cdc99: c[0], cdc999: c[1], pass: Math.abs(d.t99 - c[0]) <= 0.5 && Math.abs(d.t999 - c[1]) <= 0.5 };
    });
  }

  var CDC_B1 = { 2: [138, 207], 4: [69, 104], 6: [46, 69], 8: [35, 52], 10: [28, 41], 12: [23, 35], 15: [18, 28], 20: [14, 21], 50: [6, 8] };

  function runTests() {
    var out = [];
    function add(id, name, computed, expected, unit, tol, note, absTol) {
      var err = expected !== 0 ? Math.abs(computed - expected) / Math.abs(expected) : Math.abs(computed);
      var pass = absTol !== undefined ? Math.abs(computed - expected) <= absTol : err <= tol;
      out.push({ id: id, name: name, computed: computed, expected: expected, unit: unit, relErr: err, tol: tol, abs: absTol, pass: pass, note: note || '' });
    }
    var p, P, C, y, F, o, i;

    // T1 exponential decay, 12 ACH
    var d = decayTest(12, 60);
    add('decay', 'Exponential decay: largest deviation (C/C₀)', d.maxErr, 0, '', 0, 'Balanced 12 ACH, no flow through the door, source off, no deposition, mixing factor 1. Expected: C₀·exp(−ACH·t).', DECAY_TOL);
    add('t99', '99% clearance time, 12 ACH', d.t99, d.t99exp, 'min', 1e-4, 'Analytic: ln(100)/ACH.');

    // T2 steady state with a constant source
    p = testParams({ Qs_R: 600, Qe_R: 600, qGen: 12.7 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: false, sourceOn: true };
    y = steady(P, C, { y0: isoState(P, wFromRH(20, 0.5, P.pAtm)), hours: 6, dt: 5 });
    o = outputs(P, C, y);
    add('steady', 'Steady concentration, constant source', o.cqR, 12.7 / 600, 'quanta/m³', 1e-6, 'Analytic: source rate S over ventilation flow Q, 12.7 quanta/h over 600 m³/h.');

    // T3 pressure from the orifice equation
    p = testParams({ Qs_R: 380, Qe_R: 600, A_env_int: 0.0465 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: false, sourceOn: false };
    y = isoState(P, wFromRH(20, 0.5, P.pAtm)); F = flows(P, C, y);
    var dQ = 220 / 3600, expDP = -0.5 * F.rhoR * Math.pow(dQ / (0.6 * 0.0465), 2);
    add('orifice', 'Pressure difference, orifice equation', F.dPRC, expDP, 'Pa', 1e-6, 'Analytic: Δp = −ρ/2 · (ΔQ / (Cd·A))², with 220 m³/h through 465 cm² at 20 °C and sea level. The default room, warmer and more humid, shows −2.80 Pa.');
    add('massbal', 'Residual of the room mass balance', Math.abs(F.residual), 0, 'kg/s', 0, 'Mass flow in minus mass flow out.', 1e-9);
    // T3b the same flow offset through the open doorway: the pressure difference all but vanishes
    p = testParams({ Qs_R: 380, Qe_R: 600 }); P = prepare(p); P.fixMoisture = true;
    y = isoState(P, wFromRH(20, 0.5, P.pAtm)); F = flows(P, { fanOn: true, doorOpen: true, sourceOn: false }, y);
    add('opendp', 'Pressure difference across the open door', F.dPRC, -0.5 * F.rhoR * Math.pow(dQ / (0.6 * p.doorW * p.doorH), 2), 'Pa', 1e-6,
      'Analytic: the same orifice equation with the door opening as the area. The 220 m³/h offset that gives −2.8 Pa across 465 cm² of gaps gives about −0.001 Pa across 2.3 m².');

    // T4 CDC consistency: 125 cfm through 0.5 ft2
    p = testParams({ Qs_R: 380, Qe_R: 380 + 125 * 0.000471947 * 3600, A_env_int: 0.5 * 0.09290304 }); P = prepare(p); P.fixMoisture = true;
    y = isoState(P, wFromRH(20, 0.5, P.pAtm)); F = flows(P, C, y);
    add('cdc125', 'CDC example: 125 cfm offset, 0.5 ft² leakage', F.dPRC, DP_MIN, 'Pa', 0.10, 'The 2.5 Pa of the guideline corresponds to a discharge coefficient of about 0.62; the model uses 0.60, hence the difference.');

    // T5 buoyancy-driven doorway exchange with zero net flow
    p = testParams({ Qs_R: 400, Qe_R: 400, Tset_R: 23, T_C: 21 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: true, sourceOn: false };
    var w0 = wFromRH(21, 0.5, P.pAtm);
    y = isoState(P, w0); F = flows(P, C, y);
    var Tm = 0.5 * (23 + 21) + 273.15, expQ = (0.6 / 3) * p.doorW * Math.pow(p.doorH, 1.5) * Math.sqrt(G * 2 / Tm);
    add('doorway', 'Two-way exchange through the open door, temperature difference 2 °C', F.mDout / F.rhoR, expQ, 'm³/s', 0.01, 'Analytic: (Cd/3) · W · H · √(g·H·ΔT/T), with Cd = 0.60 and no turbulence. The closed-door gap uses the same routine.');
    add('doorbal', 'Residual of the mass balance with the door open', Math.abs(F.residual), 0, 'kg/s', 0, 'Mass flow in minus mass flow out, with two-way flow present.', 1e-9);

    // T5b open doorway: stratification factor, room-air turbulence, coherent stream (Lidwell 1977)
    p = testParams({ Qs_R: 400, Qe_R: 400, Tset_R: 23, T_C: 21, stratFac: 1.5 }); P = prepare(p); P.fixMoisture = true;
    y = isoState(P, w0); F = flows(P, C, y);
    add('strat', 'Exchange with a doorway temperature difference 1.5 times the room temperature difference', F.mDout / F.rhoR, expQ * Math.sqrt(1.5), 'm³/s', 0.01,
      'Analytic: the same relation with 1.5·ΔT in place of ΔT. Lidwell (1977): the difference between the rooms at mid height is 2/3 of that between the top and the bottom of the doorway.');
    p = testParams({ Qs_R: 400, Qe_R: 400, Tset_R: 21, T_C: 21, uTurb: 0.09, Cd_door: 0.65 }); P = prepare(p); P.fixMoisture = true;
    y = isoState(P, w0); F = flows(P, C, y);
    add('turb0', 'Exchange by turbulence through the open door, no temperature difference', F.mDout / F.rhoR, 0.09 * p.doorW * p.doorH / 2, 'm³/s', 1e-9, 'Analytic: u · W · H / 2, the turbulence velocity u on each half of the door width; here u = 0.09 m/s.');
    var TL = 291.6 - 273.15;   // Lidwell's factor 7.25 = T / (2 g H) with H = 2.05 m gives T = 291.6 K
    // Lidwell (1977) Table 1, velocity that stops back-flow, calculated rows: [doorway temperature difference in °C, m/s]
    function worstLid(tab, hRecv) {
      return tab.reduce(function (w, c) { return Math.max(w, Math.abs(doorCritVelocity(2.05, c[0], TL, 0.65, 0.14, hRecv) - c[1])); }, 0);
    }
    add('lid', 'Velocity that stops back-flow: largest deviation from the published calculation, 6 temperature differences',
      worstLid([[0, 0.10], [0.5, 0.17], [1, 0.21], [2, 0.27], [5, 0.39], [10, 0.53]], 0), 0, 'm/s', 0,
      'Lidwell (1977) Table 1, row "pressure summation with turbulence", 0 to 10 °C. Allowed: the rounding of the source plus 1% of its largest value, because the source treats the two air densities as equal.', 0.005 + 0.01 * 0.53);
    add('coh', 'The same with the coherent-stream correction, 8 temperature differences',
      worstLid([[0, 0.10], [0.5, 0.18], [1, 0.22], [2, 0.31], [3, 0.41], [5, 0.61], [7, 0.78], [10, 0.95]], 2.95), 0, 'm/s', 0,
      'Lidwell (1977) Table 1, row "coherent outflow". The curve of his Fig. 7 was digitised so as to reproduce this row, so the test guards the digitisation and is no independent check.', 0.005 + 0.01 * 0.95);

    // T5c door movement
    p = testParams({ swingFrac: 0.21, swingClose: 0.17, passVol: 0.3, Tset_R: 23, T_C: 21 }); P = prepare(p); P.fixMoisture = true;
    y = isoState(P, w0); y[IR + SQ] = 1; F = flows(P, C, y);
    var tot0 = F.MR * y[IR + SQ] + F.MC * y[IC + SQ];
    doorSwing(P, C, y); doorSwing(P, { fanOn: true, doorOpen: false, sourceOn: false }, y);
    add('swingcons', 'Conservation of aerosol while the door opens and closes', F.MR * y[IR + SQ] + F.MC * y[IC + SQ], tot0, 'quanta', 1e-12, 'The total in room and corridor must not change when the leaf carries air across.');

    // T6 two-zone analytical solution (constant flows, door open)
    p = testParams({ Qs_R: 380, Qe_R: 600, Tset_R: 23, T_C: 21, qGen: 12.7 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: true, sourceOn: true };
    y = isoState(P, w0); F = flows(P, C, y);
    var a11 = -(F.mSe + F.mCRe) / F.MR, a12 = F.mCRe / F.MR, a21 = F.mRC / F.MC, a22 = -(F.mSC + F.mMk + F.mRC) / F.MC, b1 = P.qS / F.MR;
    function analytic2(t) {
      var tr = a11 + a22, det = a11 * a22 - a12 * a21, disc = Math.sqrt(tr * tr - 4 * det), l1 = 0.5 * (tr + disc), l2 = 0.5 * (tr - disc);
      var xs1 = (-b1 * a22) / det, xs2 = (a21 * b1) / det;     // steady state: A xs = -b
      var c1 = -xs1, c2 = -xs2;                             // x(0) = 0  ->  u(0) = -xs
      // u(t) = α v1 e^{l1 t} + β v2 e^{l2 t}, v_i = [a12, l_i - a11]
      var v1b = l1 - a11, v2b = l2 - a11;
      var beta = (c2 - c1 * v1b / a12) / (v2b - v1b), alpha = c1 / a12 - beta;
      return [xs1 + alpha * a12 * Math.exp(l1 * t) + beta * a12 * Math.exp(l2 * t), xs2 + alpha * v1b * Math.exp(l1 * t) + beta * v2b * Math.exp(l2 * t)];
    }
    function simulate2(dt) { var yy = isoState(P, w0); for (var s = 0; s < Math.round(1200 / dt); s++) step(P, C, yy, dt); return yy; }
    var y1 = simulate2(1), an = analytic2(1200);
    add('twozoneR', 'Two-zone analytic solution, room (20 min)', y1[IR + SQ] * F.rhoR, an[0] * F.rhoR, 'quanta/m³', 1e-6, 'Compared with the eigenvalue solution.');
    add('twozoneC', 'Two-zone analytic solution, corridor (20 min)', y1[IC + SQ] * F.rhoC, an[1] * F.rhoC, 'quanta/m³', 1e-6, 'Compared with the eigenvalue solution.');
    var y2 = simulate2(4);
    add('timestep', 'Time-step sensitivity (1 s against 4 s)', y2[IR + SQ] * F.rhoR, y1[IR + SQ] * F.rhoR, 'quanta/m³', 1e-6, 'A fourfold step must leave the result unchanged (fourth-order Runge–Kutta, fixed flows).');
    // the same with the humidity free, so that densities and flows change during the run
    p = defaults(); P = prepare(p);
    function failure(dt) {
      var yy = steady(P, { fanOn: true, doorOpen: false, sourceOn: true }), cc = { fanOn: false, doorOpen: true, sourceOn: true }, n2;
      doorSwing(P, cc, yy); for (n2 = 0; n2 < Math.round(600 / dt); n2++) step(P, cc, yy, dt);
      return yy[IC + SQ] * flows(P, cc, yy).rhoC;
    }
    add('timestepfree', 'Time-step sensitivity with the humidity free (1 s against 4 s)', failure(4), failure(1), 'quanta/m³', 1e-5,
      'Default room, fan stopped and door opened for 10 min; corridor concentration. Flows are held over each step, so the error falls only with the first power of the step.');

    // T7 Wells–Riley, steady exposure for one hour
    p = testParams({ Qs_R: 600, Qe_R: 600, qGen: 12.7, pBreath: 1.2 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: false, sourceOn: true };
    y = steady(P, C, { y0: isoState(P, wFromRH(20, 0.5, P.pAtm)), hours: 6, dt: 5 });
    for (i = 0; i < 3600; i++) step(P, C, y, 1);
    add('wellsriley', 'Wells–Riley, steady exposure for 1 h', 1 - Math.exp(-y[IDR]), 1 - Math.exp(-12.7 * 1.2 * 1 / 600), '', 1e-6, 'Analytic: 1 − exp(−q·p·t/Q), with q = 12.7 quanta/h emitted, breathing rate p = 1.2 m³/h, t = 1 h and ventilation flow Q = 600 m³/h.');

    // T7b mixing factor, portable HEPA, deposition, CO2 and moisture balances
    function decayRatio(over, seconds, idx, ctl) {
      var pp = testParams(over), PP = prepare(pp); PP.fixMoisture = true;
      var CC = ctl || { fanOn: true, doorOpen: false, sourceOn: false }, yy = isoState(PP, wFromRH(20, 0.5, PP.pAtm)), k2;
      yy[idx] = 1;
      for (k2 = 0; k2 < seconds; k2++) step(PP, CC, yy, 1);
      return { ratio: yy[idx], P: PP };
    }
    var V0 = DEFAULTS.V_R, dr;
    dr = decayRatio({ Qs_R: 12 * V0, Qe_R: 12 * V0, K_mix: 3 }, 1800, IR + SQ);
    add('mixing', 'Decay with mixing factor 3 (30 min)', dr.ratio, Math.exp(-12 / 3 * 0.5), '', 1e-6, 'Analytic: exp(−ACH·t/k) with the mixing factor k, as in the footnote to CDC Table B.1.');
    dr = decayRatio({ Qs_R: 380, Qe_R: 600, A_env_int: 0.0465, K_mix: 2 }, 1800, IR + SQ);
    add('mixleak', 'Mixing factor 2 with infiltration through the leaks (30 min)', dr.ratio, Math.exp(-600 / V0 / 2 * 0.5), '', 1e-6,
      'Analytic: exp(−ACH·t/k) with the ACH of the exhaust flow. The factor applies to all air passing through the room, supply and infiltration alike.');
    dr = decayRatio({ Qs_R: 380, Qe_R: 600, A_env_int: 0.0465, K_mix: 3 }, 1800, IR + SQ, { fanOn: false, doorOpen: false, sourceOn: false });
    add('mixstop', 'Mixing factor 3 with the exhaust fan stopped (30 min)', dr.ratio, Math.exp(-380 / V0 / 3 * 0.5), '', 1e-6,
      'Analytic: exp(−Qs·t/(k·V)) with the supply flow Qs. The factor acts whatever outlet the air leaves by.');
    dr = decayRatio({ Qs_R: 6 * V0, Qe_R: 6 * V0, hepaOn: true, Q_hepa: 6 * V0 }, 1200, IR + SQ);
    add('hepa', 'Decay with a portable HEPA unit (20 min)', dr.ratio, Math.exp(-(6 + 0.9997 * 6) / 3), '', 1e-6, 'Analytic: exp(−(Q + η·Qh)·t/V); Qh is the airflow of the HEPA unit and η its efficiency.');
    dr = decayRatio({ Qs_R: 6 * V0, Qe_R: 6 * V0, hepaOn: true, Q_hepa: 6 * V0, K_mix: 2 }, 1200, IR + SQ);
    add('hepamix', 'The same with mixing factor 2', dr.ratio, Math.exp(-(6 + 0.9997 * 6) / 2 / 3), '', 1e-6, 'Analytic: exp(−(Q + η·Qh)·t/(k·V)). The clean air of the unit is subject to the same factor as the ventilation.');
    // aerosol leaving a badly mixed room is conserved: fan stopped, no deposition, no facade leak, clean supply
    p = testParams({ Qs_R: 380, Qe_R: 600, A_door_closed: 0.027, A_env_int: 0.0145, K_mix: 2, qGen: 12.7 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: false, doorOpen: false, sourceOn: true };
    y = steady(P, C, { y0: isoState(P, wFromRH(20, 0.5, P.pAtm)) }); F = flows(P, C, y);
    add('mixcons', 'Aerosol passed on by the corridor, fan stopped, mixing factor 2', (F.mSC + F.mMk + F.mRC) * y[IC + SQ] * 3600, 12.7, 'quanta/h', 1e-6,
      'At steady state everything the source emits leaves the room through the leaks and then leaves the corridor, although the air escaping from a badly mixed room is cleaner than the room average.');
    dr = decayRatio({ Qs_R: 0, Qe_R: 0, depModel: 'gravity', Np05: 0, nR: 0, nC: 0, pm25: 0, pm10: 0 }, 1800, IR + SN + 5);
    add('settling', 'Settling in an unventilated room, 5–10 µm (30 min)', dr.ratio,
      Math.exp(-vSettle(dr.P.dBin[5], dr.P.rhoP, 293.15, dr.P.pAtm) / dr.P.H_R * 1800), '', 1e-6, 'Analytic: exp(−v·t/H) with the Stokes settling velocity v and the room height H.');
    dr = decayRatio({ Qs_R: 0, Qe_R: 0, depModel: 'measured', Np05: 0, nR: 0, nC: 0, pm25: 0, pm10: 0 }, 1800, IR + SN + 1);
    add('measdep', 'Decay at the measured deposition rate, 0.3–0.5 µm (30 min)', dr.ratio, Math.exp(-0.30 * 0.5), '', 1e-6, 'Analytic: exp(−λ·t) with the loss rate λ = 0.30 h⁻¹.');
    p = testParams({ Qs_R: 600, Qe_R: 600, nR: 2, gCO2: 18, co2_out: 430 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: false, sourceOn: false };
    o = outputs(P, C, steady(P, C, { hours: 8, dt: 5 }));
    add('co2', 'Steady CO₂, two people, 600 m³/h of outdoor air', o.co2R, 430 + 2 * 18 / 1000 * (293.15 / 273.15) / 600 * 1e6, 'ppm', 1e-6, 'Analytic: outdoor concentration + G/Q; G is the volumetric generation converted from 0 °C to 20 °C.');
    p = testParams({ Qs_R: 600, Qe_R: 600, nR: 2, gCO2: 18, co2_out: 430, alt: 1795 }); P = prepare(p); P.fixMoisture = true;
    o = outputs(P, C, steady(P, C, { hours: 8, dt: 5 }));
    add('co2alt', 'Steady CO₂, the same room at 1,795 m altitude', o.co2R, 430 + 2 * 18 / 1000 * (293.15 / 273.15) * (P0 / pAtm(1795)) / 600 * 1e6, 'ppm', 1e-6, 'The same amount of CO₂ is a larger fraction of thinner air: G · (101.325 kPa / p).');
    p = testParams({ Qs_R: 600, Qe_R: 600, T_out: 5, RH_out: 0.8, nR: 2, qLat: 45, Tset_R: 23 }); P = prepare(p);
    o = outputs(P, C, steady(P, C, { hours: 12, dt: 5 }));
    add('moisture', 'Steady humidity ratio, two people', o.wR * 1000, (P.wO + 2 * 45 / HFG / (o.rhoR * 600 / 3600)) * 1000, 'g/kg', 1e-6, 'Analytic: supply humidity ratio + water vapour generation / air mass flow.');

    // T7c leakage area from a measured pressure point; analytic steady state against time marching
    p = defaults(); p.Qe_R = p.Qs_R + 108; P = prepare(p); C = { fanOn: true, doorOpen: false, sourceOn: false }; y = blankState(P);
    setLeak(p, leakFromPoint(p, 108, 0.36, y)); P = prepare(p);
    add('leakcal', 'Pressure difference with the leakage set from a measurement', flows(P, C, y).dPRC, -0.36, 'Pa', 1e-6, 'A room measured at −0.36 Pa with an offset of 108 m³/h (30 L/s): the leakage area is found with the model itself and the point must come back, here in the default room at 23 °C beside a 21 °C corridor.');
    p = defaults(); P = prepare(p); C = { fanOn: true, doorOpen: true, sourceOn: true };
    y = steady(P, C); o = outputs(P, C, y);
    var sq = steadyQuanta(P, C, y);
    add('steadylinR', 'Steady state, linear solution against time stepping (room)', sq.cqR, o.cqR, 'quanta/m³', 1e-7, 'Door open, fan running, default mixing factor. The uncertainty analysis uses this linear solution.');
    add('steadylinC', 'Steady state, linear solution against time stepping (corridor)', sq.cqC, o.cqC, 'quanta/m³', 1e-7, 'The same state, corridor.');
    // clearance with the door open: the two-zone solution against stepping the model until 1% is left
    var c0 = y[IR + SQ], tc = 0, Coff = { fanOn: true, doorOpen: true, sourceOn: false };
    while (y[IR + SQ] > 0.01 * c0 && tc < 4 * 3600) { step(P, Coff, y, 1); tc++; }
    add('clear2', '99% clearance time with the door open', sq.t99, tc / 60, 'min', 2e-3, 'The source stops with room and corridor at their steady state. The corridor returns aerosol to the room, so the room clears far more slowly than its own air change rate suggests. Compared with stepping the model in time.');
    add('expm', 'Matrix exponential behind the clearance time', expm([[-3, 1], [2, -4]], 3)[0][0], (2 * Math.exp(-6) + Math.exp(-15)) / 3, '', 1e-10,
      'Analytic: the matrix [[−3, 1], [2, −4]] has the eigenvalues −2 and −5, so the first element of exp(3·M) is (2·e⁻⁶ + e⁻¹⁵)/3.');

    // T7d anteroom: two pressures from two mass balances, three zones in the transport
    p = testParams({ anteroom: true, Qs_R: 380, Qe_R: 600, Qs_A: 0, A_door_closed: 0.02, A_door2_closed: 0.02 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: true, doorOpen: false, door2Open: false, sourceOn: false };
    y = isoState(P, wFromRH(20, 0.5, P.pAtm)); F = flows(P, C, y);
    var dpGap = -0.5 * F.rhoR * Math.pow(dQ / (0.6 * 0.02), 2);
    add('ante_series', 'Anteroom: pressure difference room − anteroom, two equal gaps in series', F.dPRA, dpGap, 'Pa', 1e-9,
      'Analytic: the 220 m³/h offset of the room is drawn from the corridor through the gap of the corridor door and then through the gap of the room door, 200 cm² each; the orifice equation gives the same difference across each.');
    add('ante_series2', 'Anteroom: pressure difference anteroom − corridor, the same case', F.dPAC, dpGap, 'Pa', 1e-9, 'The second gap of the same series.');
    p = defaults(); p.anteroom = true; P = prepare(p); y = blankState(P);
    var worstRes = 0;
    [[true, false, false], [true, true, false], [true, false, true], [false, true, true]].forEach(function (c) {
      var Fx = flows(P, { fanOn: c[0], doorOpen: c[1], door2Open: c[2], sourceOn: true }, y);
      worstRes = Math.max(worstRes, Math.abs(Fx.residual), Math.abs(Fx.residualA));
    });
    add('ante_massbal', 'Anteroom: largest residual of the two mass balances', worstRes, 0, 'kg/s', 0,
      'Default room with anteroom; doors closed, room door open, corridor door open, and both doors open with the fan stopped.', 1e-9);
    p = testParams({ anteroom: true, Qs_R: 380, Qe_R: 600, A_door_closed: 0.027, A_door2_closed: 0.027, A_env_int: 0.0145, K_mix: 2, qGen: 12.7 }); P = prepare(p); P.fixMoisture = true;
    C = { fanOn: false, doorOpen: false, door2Open: false, sourceOn: true };
    y = steady(P, C, { y0: isoState(P, wFromRH(20, 0.5, P.pAtm)), hours: 12 }); F = flows(P, C, y);
    add('ante_cons', 'Anteroom: aerosol passed on by the corridor, fan stopped, mixing factor 2', (F.mSC + F.mMk + F.mRC + F.mD2out) * y[IC + SQ] * 3600, 12.7, 'quanta/h', 1e-6,
      'No deposition, clean supply air. Everything the source emits reaches the corridor, through the wall leaks and through the anteroom, and leaves it again.');
    p = defaults(); p.anteroom = true; P = prepare(p); C = { fanOn: false, doorOpen: true, door2Open: false, sourceOn: true };
    y = steady(P, C, { hours: 12 }); o = outputs(P, C, y); sq = steadyQuanta(P, C, y);
    add('ante_steadylin', 'Anteroom: steady state, linear solution against time stepping', Math.max(Math.abs(sq.cqR / o.cqR - 1), Math.abs(sq.cqC / o.cqC - 1), Math.abs(sq.cqA / o.cqA - 1)), 0, '', 0,
      'Fan stopped and room door open, so that room, anteroom and corridor all carry aerosol. Largest relative deviation of the three concentrations.', 1e-6);
    p = defaults(); P = prepare(p); C = { fanOn: true, doorOpen: false, door2Open: false, sourceOn: true };
    var dpNone = flows(P, C, blankState(P)).dPRC;
    p = defaults(); p.anteroom = true; p.A_door2_closed = 50; p.Qs_A = 0; P = prepare(p); F = flows(P, C, blankState(P));
    add('ante_limit', 'Anteroom wide open to the corridor: room pressure of the layout without anteroom', F.ante ? F.dPRC : NaN, dpNone, 'Pa', 1e-5,
      'With an opening of 50 m² between anteroom and corridor and no anteroom supply, the anteroom takes the corridor pressure and the room must show the pressure it has without an anteroom.');

    // T8 aerosol mechanics against Hinds (1999) tabulated values and the CDC spore example
    add('slip1', 'Slip correction, 1 µm', slip(1e-6, 293.15, P0), 1.155, '', 0.005, 'Tabulated value, Hinds (1999).');
    add('vts1', 'Settling velocity, 1 µm, 1,000 kg/m³', vSettle(1e-6, 1000, 293.15, P0), 3.48e-5, 'm/s', 0.01, 'Tabulated value, Hinds (1999).');
    add('vts10', 'Settling velocity, 10 µm, 1,000 kg/m³', vSettle(10e-6, 1000, 293.15, P0), 3.06e-3, 'm/s', 0.01, 'Tabulated value, Hinds (1999).');
    add('spore', 'Settling velocity, 3 µm spore', vSettle(3e-6, 1000, 293.15, P0) * 100, 0.03, 'cm/s', 0.10, 'CDC guideline p. 20: about 0.03 cm/s for spores of 2–3.5 µm; the source gives one significant figure.');

    // T9 psychrometrics
    add('psat', 'Saturation vapour pressure, 20 °C', pSat(20), 2339.2, 'Pa', 0.001, 'Tabulated value, ASHRAE Fundamentals.');
    add('hum', 'Humidity ratio, 24 °C, 50%, 101.325 kPa', wFromRH(24, 0.5, P0) * 1000, 9.30, 'g/kg', 0.005, 'Value from the ASHRAE psychrometric chart.');
    add('patm', 'Standard atmospheric pressure, 1,795 m', pAtm(1795) / 1000, 81.5, 'kPa', 0.005, 'Barometric formula of the International Standard Atmosphere.');

    // T10 particle model mass closure
    p = defaults(); P = prepare(p);
    var m25 = 0, m10 = 0;
    for (i = 0; i < NB; i++) { var mm = P.xOut[SN + i] * P.rhoO * P.mpBin[i] * 1e9; if (BINS[i][1] <= 2.5) m25 += mm; m10 += mm; }
    add('pm25', 'Outdoor PM2.5 recovered from the size classes', m25, p.pm25, 'µg/m³', 1e-9, 'A round trip through two parts of the code: mass split into size classes and converted to number, then summed back to mass.');
    add('pm10', 'Outdoor PM10 recovered from the size classes', m10, p.pm10, 'µg/m³', 1e-9, 'The same round trip for PM10.');
    return out;
  }

  /* ---------- the quanta balance as a linear system (flows and air states frozen) ---------- */
  // M x = b for a few unknowns, by Gaussian elimination with partial pivoting. null when M is singular.
  function linSolve(M, b) {
    var n = b.length, A = M.map(function (row, r) { return row.concat(b[r]); }), x = new Array(n), i, j, k, piv, t, f;
    for (k = 0; k < n; k++) {
      piv = k;
      for (i = k + 1; i < n; i++) if (Math.abs(A[i][k]) > Math.abs(A[piv][k])) piv = i;
      if (A[piv][k] === 0) return null;
      t = A[k]; A[k] = A[piv]; A[piv] = t;
      for (i = k + 1; i < n; i++) { f = A[i][k] / A[k][k]; for (j = k; j <= n; j++) A[i][j] -= f * A[k][j]; }
    }
    for (i = n - 1; i >= 0; i--) { t = A[i][n]; for (j = i + 1; j < n; j++) t -= A[i][j] * x[j]; x[i] = t / A[i][i]; }
    return x;
  }
  function matMul(A, B, f) {       // A B f
    var n = A.length, C = [], i, j, k, v, row;
    for (i = 0; i < n; i++) { row = new Array(n); for (j = 0; j < n; j++) { v = 0; for (k = 0; k < n; k++) v += A[i][k] * B[k][j]; row[j] = v * f; } C.push(row); }
    return C;
  }
  // exp(M t): Taylor series of order 12 for M t / 2^s, squared s times.
  function expm(M, t) {
    var n = M.length, norm = 0, s = 0, i, j, k, r, h, E = [], term;
    for (i = 0; i < n; i++) { r = 0; for (j = 0; j < n; j++) r += Math.abs(M[i][j] * t); if (r > norm) norm = r; }
    while (norm > 0.5 && s < 1100) { norm /= 2; s++; }
    h = t / Math.pow(2, s);
    for (i = 0; i < n; i++) { E.push(new Array(n)); for (j = 0; j < n; j++) E[i][j] = i === j ? 1 : 0; }
    term = E.map(function (row) { return row.slice(); });
    for (k = 1; k <= 12; k++) {
      term = matMul(term, M, h / k);
      for (i = 0; i < n; i++) for (j = 0; j < n; j++) E[i][j] += term[i][j];
    }
    for (i = 0; i < s; i++) E = matMul(E, E, 1);
    return E;
  }
  // Minutes until the room (first unknown of dx/dt = M x) has lost 99% once its source stops. The start is the steady state
  // the source had set up, so what the other zones hand back is counted: with a door open or the fan stopped the room
  // clears far more slowly than its own air change rate suggests. Infinity when it never clears.
  function clearTime(M) {
    var n = M.length, alone = true, feeds = false, i;
    if (!(M[0][0] < 0)) return Infinity;
    for (i = 1; i < n; i++) { if (M[0][i] !== 0) alone = false; if (M[i][0] !== 0) feeds = true; }
    if (alone || !feeds) return Math.log(100) / -M[0][0] / 60;                 // nothing returns: the room alone
    var x0 = linSolve(M, M.map(function (_, r) { return r === 0 ? -1 : 0; })); // steady state of a unit source in the room
    if (!x0 || !(x0[0] > 0) || !isFinite(x0[0])) return Infinity;
    function left(t) { var E = expm(M, t), v = 0, j; for (j = 0; j < n; j++) v += E[0][j] * x0[j]; return v - 0.01 * x0[0]; }
    var lo = 0, flo = 0.99 * x0[0], hi = Math.log(100) / -M[0][0], fhi = left(hi), k = 0;   // the room alone is a lower bound
    while (fhi > 0) { if (++k > 60) return Infinity; lo = hi; flo = fhi; hi *= 2; fhi = left(hi); }
    return brent(left, lo, hi, flo, fhi, 1e-9) / 60;                           // the decay is monotonic
  }
  // Transport matrix of the quanta, per second, in the order room, corridor and, if there is one, anteroom.
  function quantaMatrix(P, F) {
    var pen = P.pen[SQ] * (1 - P.fOA), lam = P.lamIn[SQ];
    var back = F.mIn > 0 ? (F.mS * pen + F.mCR) / F.mIn : 0;   // corridor aerosol in the air entering the room, per unit of the corridor's
    if (F.ante) {
      // the air leaving the room is fMix xR + gC xC + gA xA (see deriv)
      var gC = (1 - F.fMix) * back, gA = F.mIn > 0 ? (1 - F.fMix) * F.mAR / F.mIn : 0;
      return [
        [-(F.mSe + F.mARe + F.mCRe + F.mORe + F.mH * P.etaH[SQ]) / F.MR - (P.depR[SQ] + lam), (F.mSe * pen + F.mCRe) / F.MR, F.mARe / F.MR],
        [F.mRC * F.fMix / F.MC, -((F.mSC + F.mMk) * (1 - pen) + F.mRC * (1 - gC) + F.mD2out) / F.MC - (P.depC[SQ] + lam), (F.mRC * gA + F.mD2out) / F.MC],
        [F.mRA * F.fMix / F.MA, (F.mSA * pen + F.mRA * gC + F.mD2in) / F.MA, -(F.mSA + F.mRA * (1 - gA) + F.mD2in) / F.MA - (P.depA[SQ] + lam)]];
    }
    return [
      [-(F.mSe + F.mCRe + F.mORe + F.mH * P.etaH[SQ]) / F.MR - (P.depR[SQ] + lam), (F.mSe * pen + F.mCRe) / F.MR],
      [F.mRC * F.fMix / F.MC, -((F.mSC + F.mMk) * (1 - pen) + F.mRC * (1 - (1 - F.fMix) * back)) / F.MC - (P.depC[SQ] + lam)]];
  }
  // Steady quanta concentrations by a linear solve, and the clearance time of the room.
  function steadyQuanta(P, C, y, F) {
    F = F || flows(P, C, y);
    var M = quantaMatrix(P, F), b = M.map(function (_, r) { return r === 0 ? -(C.sourceOn ? P.qS : 0) / F.MR : 0; });
    var x = linSolve(M, b) || M.map(function () { return Infinity; });      // singular: no steady state, the room fills up
    x = x.map(function (v) { return Math.abs(v) < 1e-12 * Math.abs(x[0]) ? 0 : v; });   // rounding of the solve where nothing arrives
    var res = { F: F, cqR: x[0] * F.rhoR, cqC: x[1] * F.rhoC, ratio: x[0] > 0 ? (x[1] * F.rhoC) / (x[0] * F.rhoR) : 0 };
    if (F.ante) res.cqA = x[2] * F.rhoA;
    // worked out only when read: with a door open it costs far more than the solve, and most callers never ask for it
    Object.defineProperty(res, 't99', { enumerable: true, get: function () { return clearTime(M); } });
    return res;
  }

  /* ---------- one exit of a person ---------- */
  var T_HOLD = 10;   // s a door stands open while somebody walks through
  // The room door opens, stands open for T_HOLD and closes; with an anteroom the person waits tAnte there and the corridor
  // door does the same. Fan and source keep running. Returns the quanta that reach the corridor and the volume of room air
  // that would carry them, m3. The corridor serves as the counter: it is made huge, unventilated and free of deposition, so
  // that nothing delivered is lost or handed back. The source is set to one quantum per second and the suite to the steady
  // state of that source, so that the volume does not depend on the patient.
  function exitRun(P, y0) {
    var Q = Object.assign({}, P, { qS: 1, V_C: 1e9 * P.V_C, QsC: 0, depC: new Float64Array(NSP) }), y = new Float64Array(y0);
    var C = { fanOn: true, doorOpen: false, door2Open: false, sourceOn: true };
    var n0 = steadyQuanta(Object.assign({}, P, { qS: 1 }), C, y), cq0 = n0.cqR;
    if (!(cq0 > 0) || !isFinite(cq0) || n0.F.sealed || n0.F.sealedA) return { quanta: NaN, vol: NaN };   // no steady state to start from
    y[IR + SQ] = cq0 / n0.F.rhoR; y[IC + SQ] = 0; y[IA + SQ] = Q.anteroom ? n0.cqA / n0.F.rhoA : 0;
    function hold(sec) {                    // flows frozen while nothing moves
      var F = flows(Q, C, y), n = Math.ceil(sec * airRate(F) / 0.2), k;
      for (k = 0; k < n; k++) step(Q, C, y, sec / n, F);
    }
    function pass(which) {
      var key = which === 2 ? 'door2Open' : 'doorOpen';
      C[key] = true; doorSwing(Q, C, y, which); hold(T_HOLD); C[key] = false; doorSwing(Q, C, y, which);
    }
    pass(1);
    var left = Q.anteroom ? y[IA + SQ] * n0.F.rhoA / cq0 : NaN;   // anteroom concentration over the room's, as the room door closes
    if (Q.anteroom) { if (Q.tAnte > 0) hold(Q.tAnte); pass(2); }
    var quanta = y[IC + SQ] * flows(Q, C, y).MC;
    return { quanta: quanta, vol: quanta / cq0, ante: left };
  }

  /* ---------- comparison with published measurements ---------- */
  // Door helpers. The room is warmer than the corridor by dT, the temperature difference between top and bottom of the doorway.
  function airPair(dT, Tmean) { return { rhoR: rhoAir(Tmean + dT / 2, 0, P0), rhoC: rhoAir(Tmean - dT / 2, 0, P0), Tm: Tmean + 273.15 }; }
  function doorSolve(mNetIn, a, W, H, Cd, pT, hR, hC) {
    function f(x) { var d = openDoor(x, a.rhoC, a.rhoR, W, H, Cd, pT, 1, hR, hC, a.Tm); return d.mIn - d.mOut - mNetIn; }
    var lo = -1, hi = 1, flo = f(lo), fhi = f(hi), n = 0;
    while (flo > 0 && n++ < 60) { lo *= 4; flo = f(lo); }
    n = 0;
    while (fhi < 0 && n++ < 60) { hi *= 4; fhi = f(hi); }
    return openDoor(brent(f, lo, hi, flo, fhi, 1e-14), a.rhoC, a.rhoR, W, H, Cd, pT, 1, hR, hC, a.Tm);
  }
  // Air exchanged each way with no net flow, m3/s.
  function doorExchange(W, H, dT, Tmean, Cd, uT) {
    var a = airPair(dT, Tmean);
    return doorSolve(0, a, W, H, Cd, turbHead(uT, Cd, a.rhoC, a.rhoR), 0, 0).mOut / a.rhoR;
  }
  // Mean net outflow velocity over the door area at which inflow to the warmer room just stops, m/s.
  // hRecv: ceiling height of the space the warm air enters; zero leaves the coherent-stream correction out.
  function doorCritVelocity(H, dT, Tmean, Cd, uT, hRecv) {
    var a = airPair(dT, Tmean), pT = turbHead(uT, Cd, a.rhoC, a.rhoR), bD = (a.rhoC - a.rhoR) * G;
    // inflow is strongest at the floor on the half where turbulence helps it; it stops when the head there falls to zero
    var d = openDoor(-(pT + bD * H / 2), a.rhoC, a.rhoR, 1, H, Cd, pT, 1, hRecv || 0, hRecv || 0, a.Tm);
    return (d.mOut - d.mIn) / a.rhoR / H;
  }
  // Inflow to the warmer room per metre of door width while a net flow of mean velocity vx leaves it, m2/s.
  function doorBackflow(H, dT, Tmean, Cd, uT, hRecv, vx) {
    var a = airPair(dT, Tmean), pT = turbHead(uT, Cd, a.rhoC, a.rhoR);
    return doorSolve(-vx * H * a.rhoR, a, 1, H, Cd, pT, hRecv || 0, hRecv || 0, a.Tm).mIn / a.rhoC;
  }
  // Outflow from the warmer room while a net flow qNetIn (m3/s) enters it, m3/s.
  function doorOutflow(W, H, dT, Tmean, Cd, uT, qNetIn, hR, hC) {
    var a = airPair(dT, Tmean);
    return doorSolve(qNetIn * a.rhoC, a, W, H, Cd, turbHead(uT, Cd, a.rhoC, a.rhoR), hR || 0, hR ? (hC || hR) : 0).mOut / a.rhoR;
  }
  // Air leaving the room during one open-hold-close cycle of a hinged door, m3. o: W, H, dT (between the rooms at mid height),
  // T, q (net flow into the room, m3/s), tHold (s fully open), pass (m3), hR, hC; the rest from the default parameters.
  function doorCycle(o) {
    var d = DEFAULTS, Cd = o.Cd || d.Cd_door, uT = o.uT === undefined ? d.uTurb : o.uT, kap = o.kap || d.stratFac;
    var Vs = sweptVol(o.W, o.H);
    var out = doorOutflow(o.W, o.H, kap * (o.dT || 0), o.T === undefined ? 21 : o.T, Cd, uT, o.q || 0, o.hR || 0, o.hC || 0);
    return (d.swingFrac + d.swingClose) * Vs + (o.pass || 0) + out * o.tHold;
  }

  // Lidwell (1977) Fig. 8: inflow per metre of door width against the net outflow velocity, read off the figure
  // (experimental points of Shaw 1976; reading error about 0.005 m2/s and 0.005 m/s).
  var FIG8 = {
    3:  [[0.057, 0.153], [0.096, 0.125], [0.109, 0.113], [0.166, 0.081], [0.195, 0.058], [0.243, 0.040], [0.297, 0.020]],
    5:  [[0.057, 0.201], [0.097, 0.172], [0.107, 0.159], [0.166, 0.127], [0.195, 0.114], [0.247, 0.085], [0.296, 0.068], [0.487, 0.012]],
    7:  [[0.058, 0.250], [0.100, 0.216], [0.110, 0.203], [0.165, 0.172], [0.194, 0.160], [0.243, 0.138], [0.294, 0.114], [0.485, 0.051]],
    10: [[0.062, 0.314], [0.099, 0.277], [0.108, 0.267], [0.165, 0.237], [0.195, 0.221], [0.242, 0.206], [0.293, 0.185], [0.487, 0.124]]
  };

  // Model results set beside published values. Every row carries its standing as evidence, st:
  //   'cal'  a model parameter was taken from this very value;
  //   'fit'  same hospital data set that supplied the door coefficients, so not independent of them;
  //   'ref'  not a measurement (a design value or a published calculation);
  //   'nt'   a measurement, but no test: the model cannot return another value;
  //   none   an independent measurement. Only these count in the summary on the page.
  // Shapes: {meas, model} single values; {measLo, measHi, modelLo, modelHi} ranges; {measT, modelT, diffT} ready-made text,
  // with rel (model/measured - 1) where a single measured value stands behind the text.
  function validation() {
    var rows = [], d = defaults(), CD = d.Cd_door, K = d.stratFac, cfm = 0.000471947;
    function one(group, label, meas, model, unit, src, note, st) {
      rows.push({ group: group, label: label, meas: meas, model: model, unit: unit, src: src, note: note || '', st: st || '' });
    }
    function range(group, label, lo, hi, mlo, mhi, unit, src, note, st) {
      rows.push({ group: group, label: label, measLo: lo, measHi: hi, modelLo: mlo, modelHi: mhi, unit: unit, src: src, note: note || '', st: st || '' });
    }
    // Glasgow hospital, with the coefficients Lidwell (1977) gives for it: turbulence velocity 0.14 m/s, ceiling 2.95 m
    var Hd = 2.05, HRg = 2.95, uL = 0.14, TL = 291.6 - 273.15;

    // 1. exchange through an open hospital doorway with no net flow (Glasgow; door 2.05 m high)
    one('door', '1.40 m door, no temperature difference', 0.1905, doorExchange(1.40, Hd, 0, 21, CD, uL), 'm³/s', 'shaw', '', 'fit');
    one('door', '0.90 m door, room temperature difference 4 °C', 0.25, doorExchange(0.90, Hd, K * 4, 21, CD, uL), 'm³/s', 'shaw',
      'The authors measured the difference between the rooms at mid height. The model takes the doorway difference as 1.5 times that.', 'fit');
    one('door', '1.40 m door, room temperature difference 4 °C', 0.38, doorExchange(1.40, Hd, K * 4, 21, CD, uL), 'm³/s', 'shaw', '', 'fit');
    [[3, 0.21], [5, 0.26], [7, 0.31], [10, 0.37]].forEach(function (c) {
      one('door', 'Per metre of width, doorway temperature difference ' + c[0] + ' °C', c[1], doorExchange(1, Hd, c[0], TL, CD, uL), 'm²/s', 'lidwell8',
        c[0] === 3 ? 'Mean of three door widths. Values read from the figure; reading error ±0.005 m²/s.' : '', 'fit');
    });
    rows.push({ group: 'door', label: '1.40 m door, 2 °C', measT: '0.240 m³/s', st: 'ref',
      modelT: doorExchange(1.40, Hd, 2, 21, CD, uL).toFixed(3) + '–' + doorExchange(1.40, Hd, K * 2, 21, CD, uL).toFixed(3) + ' m³/s',
      diffT: 'Depends on the definition', src: 'htm', note: 'A design value. The memorandum does not say which temperature difference is meant: the lower model value holds if it is the doorway difference, the upper one if it is the room difference.' });

    // 2. back-flow while a net flow leaves the warm room (Lidwell 1977, Fig. 8)
    Object.keys(FIG8).forEach(function (k) {
      var pts = FIG8[k], dT = Number(k), sum = 0, worst = 0, lo = Infinity, hi = -Infinity;
      pts.forEach(function (pt) {
        var e = doorBackflow(Hd, dT, TL, CD, uL, HRg, pt[0]) - pt[1];
        sum += e; if (Math.abs(e) > Math.abs(worst)) worst = e;
        if (pt[1] < lo) lo = pt[1]; if (pt[1] > hi) hi = pt[1];
      });
      rows.push({ group: 'back', label: 'Doorway temperature difference ' + k + ' °C, ' + pts.length + ' measured points', stat: true, lo: lo, hi: hi, mean: sum / pts.length, worst: worst, st: 'fit',
        src: 'lidwell8', note: 'Net velocity ' + pts[0][0].toFixed(2) + '–' + pts[pts.length - 1][0].toFixed(2) + ' m/s.' + (dT === 3 ? ' Values read from the figure.' : '') });
    });

    // 3. net outflow needed to stop back-flow (Whyte & Shaw 1972 as tabulated by Lidwell 1977)
    one('crit', 'No temperature difference', 0.10, doorCritVelocity(Hd, 0, TL, CD, uL, HRg), 'm/s', 'lidwell', 'The turbulence velocity of this hospital (0.14 m/s) is taken from this observation.', 'cal');
    [[0.5, 0.16], [1, 0.24], [2, 0.34], [3, 0.42]].forEach(function (c) {
      one('crit', 'Doorway temperature difference ' + c[0] + ' °C', c[1], doorCritVelocity(Hd, c[0], TL, CD, uL, HRg), 'm/s', 'lidwell', '', 'fit');
    });
    one('crit', 'Flow needed at a 1.40 m door, room temperature difference 1 °C', 0.75, doorCritVelocity(Hd, K * 1, TL, CD, uL, HRg) * 1.40 * Hd, 'm³/s', 'shaw', '', 'fit');
    one('crit', 'Flow needed at a 1.40 m door, room temperature difference 2 °C', 1.05, doorCritVelocity(Hd, K * 2, TL, CD, uL, HRg) * 1.40 * Hd, 'm³/s', 'shaw', '', 'fit');

    // 4. the same exchange at the exterior door of a test house in still air (Wilson & Kiel 1990): Q = K (W/3) (g' H^3)^0.5,
    //    K = 0.40 + 0.0045 dT. The indoor-outdoor difference is used as it stands: there is no second room to stratify.
    [2, 10, 20].forEach(function (dT) {
      var Wk = 0.91, Hk = 2.06, rI = rhoAir(20, 0, P0), rO = rhoAir(20 - dT, 0, P0), gp = G * (rO - rI) / (0.5 * (rO + rI));
      var meas = (0.40 + 0.0045 * dT) * (Wk / 3) * Math.sqrt(gp * Hk * Hk * Hk);
      one('house', dT + ' °C between indoors and outdoors', meas, doorExchange(Wk, Hk, dT, 20 - dT / 2, CD, 0), 'm³/s', 'wilson',
        dT === 2 ? 'The published value is the authors\' correlation of their tracer measurements, with an exchange coefficient of 0.41 to 0.49 where the model uses 0.65.' : '');
    });

    // 5. one open-hold-close cycle of a hinged door in a full-scale mock-up of an isolation room (door 1.10 x 2.06 m, rooms 3.0 m high)
    var kc = { W: 1.10, H: 2.06, T: 22, tHold: 8, hR: 3.0, hC: 3.0 };
    function cyc(over) { return doorCycle(Object.assign({}, kc, over)); }
    one('cycle', 'Air crossing while the door opens and closes (flow simulation of the same mock-up)', 0.412 + 0.327, (d.swingFrac + d.swingClose) * sweptVol(1.10, 2.06), 'm³', 'saarinen',
      'The shares of the leaf (21% opening, 17% closing) are taken from this result.', 'cal');
    range('cycle', 'No flow offset; ventilation at 0, 6 and 12 ACH', 1.39, 1.47, cyc({}), cyc({}), 'm³', 'kallio16', 'In the model the ventilation rate has no effect on the flow at the door.');
    one('cycle', '6 ACH, flow offset 25 L/s', 1.17, cyc({ q: 0.025 }), 'm³', 'kallio16', 'Standard deviation of the measurement 0.17 m³.');
    one('cycle', '12 ACH, flow offset 18 L/s', 1.31, cyc({ q: 0.018 }), 'm³', 'kallio16', 'Standard deviation of the measurement 0.22 m³.');
    range('cycle', 'With a person passing, 6 ACH, flow offset 22 L/s', 1.34, 1.62, cyc({ q: 0.022, pass: d.passVol }), cyc({ q: 0.022, pass: d.passVol }), 'm³', 'kallio16', 'Three measurements, by direction of passage. The model adds 0.3 m³ per passage.');
    range('cycle', 'With a person passing, 12 ACH, flow offset 18 L/s', 1.54, 1.58, cyc({ q: 0.018, pass: d.passVol }), cyc({ q: 0.018, pass: d.passVol }), 'm³', 'kallio16');
    function red(q, dT) { return 100 * (1 - cyc({ q: q, dT: dT }) / cyc({ dT: dT })); }
    [[0.09, 0, 38], [0.19, 0, 60], [0.09, 3, 31], [0.19, 3, 39]].forEach(function (c) {
      var m = red(c[0], c[1]);
      rows.push({ group: 'cycle', label: 'Reduction of the escaping air by a flow offset of ' + Math.round(c[0] * 1000) + ' L/s' + (c[1] ? ', room temperature difference 3 °C' : ', no temperature difference'),
        measT: c[2] + '%', modelT: Math.round(m) + '%', rel: m / c[2] - 1, st: '', src: 'kallio19', note: '',
        diffT: Math.abs(m - c[2]) < 0.5 ? 'Equal' : Math.round(Math.abs(m - c[2])) + ' points ' + (m < c[2] ? 'less' : 'more') + ' reduction' });
    });
    var c3 = cyc({ dT: 3 });
    rows.push({ group: 'cycle', label: 'Room temperature difference 3 °C, no flow offset', measT: 'at most 2.42 m³', modelT: c3.toFixed(2) + ' m³', st: '',
      diffT: 'At least ' + Math.round((c3 / 2.42 - 1) * 100) + '% higher', src: 'kallio19',
      note: 'The value measured for this case is not given in the abstract; 2.42 m³ is the largest of all measurements on the same mock-up. The model starts the two-way flow at full strength the moment the door opens, whereas it takes a few seconds to develop.' });
    var hy = { W: 42 * 0.0254, H: 80 * 0.0254, dT: 0.5, T: 21, tHold: 2, pass: d.passVol, hR: 2.7, hC: 2.7 };
    function hay(q) { return doorCycle(Object.assign({ q: q }, hy)); }
    range('cycle', 'NIOSH test room, 1.07 × 2.03 m door, with a person passing, flow offset 27–101 L/s', 35 * 0.0283168, 65 * 0.0283168, hay(214 * cfm), hay(57 * cfm), 'm³', 'hayden',
      'The room temperature difference is reported as less than 1.1 °C; the model uses 0.5 °C.');

    // 6. room pressure against flow offset in real rooms, m3/h
    function need(p) {
      var P = prepare(p), C = { fanOn: true, doorOpen: false, sourceOn: true }, y = blankState(P), QsR = P.QsR, qlo = 1, qhi = 600, k2, mid;
      for (k2 = 0; k2 < 60; k2++) { mid = 0.5 * (qlo + qhi); P.QeR = QsR + mid / 1000; if (flows(P, C, y).dPRC > DP_MIN) qlo = mid; else qhi = mid; }
      return 3.6 * 0.5 * (qlo + qhi);
    }
    function withLeak(key) { return need(setLeak(defaults(), LEAKS[key].A)); }
    one('press', 'CDC guideline: flow offset for 2.5 Pa (125 cfm)', 125 * cfm * 3600, need(defaults()), 'm³/h', 'cdc',
      'A design value. The default leakage area is the 0.5 ft² of the same guideline, so the row checks the orifice arithmetic only.', 'ref');
    range('press', 'Tight rooms with solid ceilings (20–29 L/s)', 72, 104.4, withLeak('tight'), withLeak('tight'), 'm³/h', 'geeslin', 'The "tight room" preset; its area is derived from this measurement.', 'cal');
    range('press', 'Rooms with suspended ceilings, after sealing the ceiling (68–79 L/s)', 244.8, 284.4, withLeak('sealed'), withLeak('sealed'), 'm³/h', 'geeslin', 'The area of the preset is derived from this measurement.', 'cal');
    range('press', 'Rooms with suspended ceilings (99–148 L/s)', 356.4, 532.8, withLeak('leaky'), withLeak('leaky'), 'm³/h', 'geeslin', 'The area of the preset is derived from this measurement.', 'cal');

    // 7. deposition loss rates by size: what the default room applies to a particle of that size
    var P0d = prepare(d);
    rows.push({ group: 'dep', label: 'Occupied, furnished house, air handler off, 0.3–10 µm', measT: '0.30–2.7 h⁻¹', modelT: '0.30–2.7 h⁻¹', diffT: '', st: 'cal', src: 'howard',
      note: 'The default rates are this measurement itself: 0.30, 0.42, 0.78, 1.4 and 2.7 h⁻¹ for the five size classes from 0.3 to 10 µm.' });
    range('dep', 'Other houses and test rooms, 0.3–0.6 µm', 0.05, 0.60, P0d.depR[SN + 1] * 3600, P0d.depR[SN + 2] * 3600, 'h⁻¹', 'deplit', 'Values of Offermann 1985, Thatcher 2002, Fogh 1997 and Vette 2001.');
    range('dep', 'Other houses and test rooms, 1–2.5 µm', 0.38, 2.95, P0d.depR[SN + 3] * 3600, P0d.depR[SN + 3] * 3600, 'h⁻¹', 'deplit', 'Offermann 1985 and Vette 2001.');
    range('dep', 'Test room, empty and furnished, 5.5 µm', 1.77, 1.88, P0d.depR[SN + 5] * 3600, P0d.depR[SN + 5] * 3600, 'h⁻¹', 'deplit', 'Fogh et al. 1997. The model column is the rate of the 5–10 µm class, to which the upper end of the measured house rates is assigned.');

    // 8. a real hospital ward: aerosol released in a patient room, counted in the room and in the corridor (Offermann et al. 2016)
    var Pn = prepare(d), Cn = { fanOn: true, doorOpen: false, sourceOn: true }, sn = steadyQuanta(Pn, Cn, blankState(Pn));
    range('hall', 'Protection efficiency of the corridor, door closed', 99.1, 99.8, 100 * (1 - sn.ratio), 100 * (1 - sn.ratio), '%', 'offermann',
      'With the door closed and the room below corridor pressure the model can return 100% only. The measurement is a two-hour mean that includes four entries and exits.', 'nt');
    var vEntry = doorCycle({ W: d.doorW, H: d.doorH, dT: 0, T: 21, q: (d.Qe_R - d.Qs_R) / 3600, tHold: 4, pass: d.passVol, hR: d.H_R, hC: d.H_C });
    range('hall', 'Lowest protection efficiency during entry and exit', 97.9, 99.5, 100 * (1 - vEntry / d.V_C), 100 * (1 - vEntry / d.V_C), '%', 'offermann',
      'The door stayed open for 4 s. The paper gives neither the corridor volume nor the temperature difference; the model uses the default room, its flow offset of 220 m³/h, a 97 m³ corridor and no temperature difference. The counter stood directly above the door. An order-of-magnitude comparison only.');

    // 9. Wells-Riley against the predictions published for the office outbreak (Nardell et al. 1991)
    var kq = -Math.log(1 - 27 / 67);
    one('wr', '15 cfm of outdoor air per person: employees infected', 27, 67 * (1 - Math.exp(-kq)), 'persons', 'nardell', 'The quanta generation rate is back-calculated from this observation.', 'cal');
    one('wr', 'Published prediction for 25 cfm', 18, 67 * (1 - Math.exp(-kq * 15 / 25)), 'persons', 'nardell', 'The authors\' own calculation with the same relation.', 'ref');
    one('wr', 'Published prediction for 35 cfm', 13, 67 * (1 - Math.exp(-kq * 15 / 35)), 'persons', 'nardell', '', 'ref');

    // 10. mixing factor: nominal air change rate over the effective one
    range('mix', 'Ceiling supply and ceiling return, heated supply air at low flow', 1 / 0.89, 1 / 0.69, d.K_mix, d.K_mix, '', 'fisk',
      'Reciprocal of the measured air change effectiveness, 0.69–0.89. The default lies in this range and rests on it. The authors regard short-circuiting as rare when the supply air is cooled.');
    one('mix', 'Room the size of a single patient room, portable HEPA unit, four mixing configurations', 1.2, d.K_mix, '', 'okla',
      'The default was first taken from this value. The report could no longer be retrieved in December 2026 and is known from excerpts only.', 'cal');

    // 11. anteroom. Tracer left in an anteroom while a technician waits there: four isolation suites of a new hospital, anterooms
    //     at 44-47 air changes per hour, sulphur hexafluoride (Rydock & Eian 2004, as reported by Hyttinen et al. 2011)
    function anteWait(ach) {
      var p = testParams({ anteroom: true, Qs_A: ach * d.V_A, Qe_R: 600 + ach * d.V_A, A_door_closed: 0.027, A_door2_closed: 0, A_env_int: 0.0145 });
      var P = prepare(p), C = { fanOn: true, doorOpen: false, door2Open: false, sourceOn: false }, y = isoState(P, P.wO), i;
      P.fixMoisture = true; y[IA + SQ] = 1;
      for (i = 0; i < 180; i++) step(P, C, y, 1);
      return 1 / y[IA + SQ];
    }
    var w44 = anteWait(44), w47 = anteWait(47), wMeas = 150 / 16;
    rows.push({ group: 'ante', label: 'Fall of the tracer concentration in the anteroom during a wait of 3 min', measT: 'about ' + wMeas.toFixed(0) + '-fold', modelT: w44.toFixed(1) + '–' + w47.toFixed(1) + '-fold',
      rel: 0.5 * (w44 + w47) / wMeas - 1, st: '', src: 'rydock', diffT: 'Within the rounding of the source',
      note: 'A technician left the patient room and waited in the anteroom before entering the corridor. The tracer there was diluted 16-fold on entry and 150-fold after 3 min, both given as approximate; the anterooms had 44–47 air changes per hour. The model treats the anteroom as perfectly mixed. Figures as reported in a review; the paper itself was not read.' });
    rows.push({ group: 'ante', label: 'Containment of an enclosure with and without an anteroom, one passage in and out', measT: '99.83% without, 99.89% with', modelT: 'not modelled', diffT: '', st: 'nt', src: 'johnson09',
      note: 'An expedient enclosure with curtains for doors and an anteroom without ventilation of its own; particles counted within 30 cm of the opening. The difference was not significant. The model has hinged doors and a ventilated anteroom, and no measurement of what such an anteroom keeps back per passage was found.' });
    return rows;
  }

  /* ---------- how sure are the results: uncertain inputs carried through to the outputs ---------- */
  // Each input is sampled over the range its sources span (Latin hypercube, fixed seed, so the numbers repeat).
  var UNC_INPUTS = [
    { k: 'leak', lo: 0.0200, hi: 0.1000, log: true }, { k: 'K_mix', lo: 1, hi: 1.5 },
    { k: 'Qs_R', lo: 0.95, hi: 1.05, rel: true }, { k: 'Qe_R', lo: 0.95, hi: 1.05, rel: true },
    { k: 'Cd_door', lo: 0.40, hi: 0.75 }, { k: 'stratFac', lo: 1.0, hi: 1.5 }, { k: 'uTurb', lo: 0.055, hi: 0.14 },
    { k: 'depFac', lo: 0, hi: 2 }, { k: 'swing', lo: 0.38, hi: 0.67 }, { k: 'passVol', lo: 0.25, hi: 0.54 }
  ];
  function rng(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function uncEval(p, yRef) {
    var P = prepare(p), y = new Float64Array(yRef);
    var n = steadyQuanta(P, { fanOn: true, doorOpen: false, sourceOn: true }, y);
    var f = steadyQuanta(P, { fanOn: false, doorOpen: false, sourceOn: true }, y);
    var o = steadyQuanta(P, { fanOn: true, doorOpen: true, sourceOn: true }, y);   // with an anteroom: its room door
    function toCorr(F) { return (F.mRC / F.rhoR + (F.ante ? F.mD2out / F.rhoA : 0)) * 3600; }   // m3/h leaving room or anteroom for the corridor
    var vExit = exitRun(P, y).vol;
    return { nDP: n.F.dPRC, nC: n.cqR, nT99: n.t99, fDP: f.F.dPRC, fQ: toCorr(f.F), fRatio: 100 * f.ratio,
      oQ: toCorr(o.F), oRatio: 100 * o.ratio, eV: vExit, ePct: 100 * vExit / p.V_C };
  }
  function uncertainty(base) {
    var N = 400, r = rng(20261120), nIn = UNC_INPUTS.length, i, j, k, cols = [], keys, out = {}, X = [];
    for (j = 0; j < nIn; j++) {          // one stratified column per input, shuffled
      var col = []; for (i = 0; i < N; i++) col.push((i + r()) / N);
      for (i = N - 1; i > 0; i--) { k = Math.floor(r() * (i + 1)); var t = col[i]; col[i] = col[k]; col[k] = t; }
      cols.push(col);
    }
    var P0b = prepare(base), yRef = steady(P0b, { fanOn: true, doorOpen: false, sourceOn: true });
    var b0 = uncEval(base, yRef), res = [];
    keys = Object.keys(b0);
    for (i = 0; i < N; i++) {
      var p = Object.assign({}, base), xi = [];
      for (j = 0; j < nIn; j++) {
        var s = UNC_INPUTS[j], u = cols[j][i], v = s.log ? s.lo * Math.pow(s.hi / s.lo, u) : s.lo + (s.hi - s.lo) * u;
        xi.push(v);
        if (s.k === 'leak') setLeak(p, v);
        else if (s.k === 'swing') { var sw0 = base.swingFrac + base.swingClose; p.swingFrac = sw0 > 0 ? base.swingFrac * v / sw0 : v / 2; p.swingClose = v - p.swingFrac; }
        else if (s.rel) p[s.k] = base[s.k] * v; else p[s.k] = v;
      }
      X.push(xi); res.push(uncEval(p, yRef));
    }
    function ranks(a) { var idx = a.map(function (v, q) { return q; }).sort(function (p1, p2) { return a[p1] - a[p2]; }), rk = new Array(a.length); idx.forEach(function (q, pos) { rk[q] = pos; }); return rk; }
    var xr = []; for (j = 0; j < nIn; j++) xr.push(ranks(X.map(function (row) { return row[j]; })));
    keys.forEach(function (key) {
      var vals = res.map(function (o2) { return o2[key]; }), sorted = vals.slice().sort(function (a, c) { return a - c; });
      function q(f) { var pos = f * (N - 1), lo = Math.floor(pos), hi = Math.min(N - 1, lo + 1); return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo); }
      var yr = ranks(vals), best = -1, bestR = 0, mean = (N - 1) / 2, den = 0;
      for (i = 0; i < N; i++) den += (yr[i] - mean) * (yr[i] - mean);
      for (j = 0; j < nIn; j++) {
        var num = 0; for (i = 0; i < N; i++) num += (xr[j][i] - mean) * (yr[i] - mean);
        var rho2 = den > 0 ? num / den : 0;
        if (Math.abs(rho2) > Math.abs(bestR)) { bestR = rho2; best = j; }
      }
      out[key] = { base: b0[key], p5: q(0.05), p50: q(0.5), p95: q(0.95), driver: best >= 0 ? UNC_INPUTS[best].k : '', rho: bestR };
    });
    out.N = N;
    out.okDP = res.filter(function (o2) { return o2.nDP <= DP_MIN; }).length / N;
    // what the open door passes when room and corridor are at the same temperature: the building's side of that result
    out.oQsameT = uncEval(Object.assign({}, base, { T_C: base.Tset_R }), yRef).oQ;
    return out;
  }

  /* ---------- city comparison at steady state ---------- */
  function cityTable(base) {
    var rows = [], C = { fanOn: true, doorOpen: false, sourceOn: true };
    ['istanbul', 'warsaw', 'nairobi'].forEach(function (ck) {
      ['cold', 'warm'].forEach(function (sk) {
        var p = applyCity(Object.assign({}, base), ck, sk);
        var P = prepare(p), y = steady(P, C), o = outputs(P, C, y), comp = compliance(P, C, o);
        var fails = comp.filter(function (r) { return r.status === 'fail'; }).map(function (r) { return r.label; });
        var failIds = comp.filter(function (r) { return r.status === 'fail'; }).map(function (r) { return r.id; });
        var warns = comp.filter(function (r) { return r.status === 'warn'; }).map(function (r) { return r.label; });
        var warnIds = comp.filter(function (r) { return r.status === 'warn'; }).map(function (r) { return r.id; });
        rows.push({ city: ck, season: sk, name: CITIES[ck].name, month: CITIES[ck].seasons[sk].label, T_out: p.T_out, RH_out: p.RH_out,
          pAtm: P.pAtm, rho: o.rhoR, dP: o.dP, TR: o.TR, rhR: o.rhR, pm25: o.pR.pm25, pm10: o.pR.pm10, pm25out: p.pm25, n05: o.pR.n05,
          co2: o.co2R, fails: fails, failIds: failIds, warns: warns, warnIds: warnIds, drifting: y.drifting });
      });
    });
    return rows;
  }

  return {
    idx: { R: IR, C: IC, A: IA, q: SQ, dR: IDR, dC: IDC },
    CITIES: CITIES, PATHOGENS: PATHOGENS, FILTERS: FILTERS, LEAKS: LEAKS, DP_MIN: DP_MIN, DOOR_FORCE_MAX: DOOR_FORCE_MAX, UNC_INPUTS: UNC_INPUTS,
    defaults: defaults, applyCity: applyCity, leakTotal: leakTotal, setLeak: setLeak, leakFromPoint: leakFromPoint,
    prepare: prepare, flows: flows, step: step, steady: steady, doorSwing: doorSwing, outputs: outputs, compliance: compliance,
    steadyQuanta: steadyQuanta, exitRun: exitRun, T_HOLD: T_HOLD, decayTest: decayTest, b1Table: b1Table, runTests: runTests, validation: validation,
    uncertainty: uncertainty, cityTable: cityTable
  };
});
