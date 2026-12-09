/**
 * Statistical primitives for change point detection: log-gamma, the
 * regularized incomplete beta, and the tail probabilities built on
 * them (Student t, Kolmogorov). Implemented from the standard formulas
 * (DLMF 8.17; Lanczos approximation) so the expression carries no
 * dependency and runs identically in the browser and on the server.
 */

/** Lanczos (g = 7) coefficients — the widely published nine-term set. */
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7,
];

const FPMIN = 1e-300;

/** Natural log of the gamma function, for z > 0. */
export function logGamma(z: number): number {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let acc = LANCZOS[0];
  for (let i = 1; i < LANCZOS.length; i += 1) {
    acc += LANCZOS[i] / (shifted + i);
  }
  const t = shifted + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(acc);
}

/**
 * Continued fraction for the incomplete beta function (DLMF 8.17.22),
 * evaluated with the modified Lentz method. Valid for
 * `x < (a + 1) / (a + b + 2)`; callers use the symmetry relation
 * outside that range.
 */
function incompleteBetaCF(a: number, b: number, x: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) {
    d = FPMIN;
  }
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m += 1) {
    const m2 = 2 * m;
    let coeff = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + coeff * d;
    if (Math.abs(d) < FPMIN) {
      d = FPMIN;
    }
    c = 1 + coeff / c;
    if (Math.abs(c) < FPMIN) {
      c = FPMIN;
    }
    d = 1 / d;
    h *= d * c;
    coeff = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + coeff * d;
    if (Math.abs(d) < FPMIN) {
      d = FPMIN;
    }
    c = 1 + coeff / c;
    if (Math.abs(c) < FPMIN) {
      c = FPMIN;
    }
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 3e-15) {
      break;
    }
  }
  return h;
}

/** Regularized incomplete beta function I_x(a, b), for a, b > 0 and x in [0, 1]. */
export function regularizedIncompleteBeta(a: number, b: number, x: number): number {
  if (x <= 0) {
    return 0;
  }
  if (x >= 1) {
    return 1;
  }
  const logFront =
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const front = Math.exp(logFront);
  if (x < (a + 1) / (a + b + 2)) {
    return (front * incompleteBetaCF(a, b, x)) / a;
  }
  return 1 - (front * incompleteBetaCF(b, a, 1 - x)) / b;
}

/**
 * Two-sided p-value for a Student t statistic with `df` degrees of
 * freedom. An undefined statistic (NaN, from a 0/0) is no evidence and
 * maps to 1; an infinite one is certainty and maps to 0.
 */
export function studentTTwoSidedP(t: number, df: number): number {
  if (Number.isNaN(t) || !(df > 0)) {
    return 1;
  }
  if (!Number.isFinite(t)) {
    return 0;
  }
  return regularizedIncompleteBeta(df / 2, 0.5, df / (df + t * t));
}

/**
 * Survival function of the Kolmogorov distribution,
 * Q(λ) = 2 Σ (−1)^{k−1} e^{−2k²λ²}. Below λ ≈ 0.2 the alternating
 * series needs many terms and the value is 1 to double precision.
 */
export function kolmogorovSF(lambda: number): number {
  if (lambda <= 0.2) {
    return 1;
  }
  let sum = 0;
  let sign = 1;
  for (let k = 1; k <= 100; k += 1) {
    const term = Math.exp(-2 * k * k * lambda * lambda);
    sum += sign * term;
    if (term < 1e-16) {
      break;
    }
    sign = -sign;
  }
  return Math.min(1, Math.max(0, 2 * sum));
}

/**
 * Guards Welch t statistics in noiseless data: a difference whose
 * standard error and magnitude both sit below this (in the caller's
 * standardized units) is no evidence rather than a 0/0.
 */
const SE_FLOOR = 1e-9;

/**
 * Two-sided p-value for a difference `diff` whose two variance
 * contributions `v1`/`v2` carry `df1`/`df2` degrees of freedom, tested
 * at the Welch–Satterthwaite degrees of freedom. The SE floor turns
 * the noiseless case into certainty about real differences and
 * indifference about vanishing ones, instead of 0/0.
 */
export function welchPValue(
  diff: number,
  v1: number,
  df1: number,
  v2: number,
  df2: number,
): number {
  if (!(v1 >= 0) || !(v2 >= 0) || df1 < 1 || df2 < 1) {
    return 1;
  }
  const se = Math.sqrt(v1 + v2);
  if (se <= SE_FLOOR) {
    return Math.abs(diff) <= SE_FLOOR ? 1 : FPMIN;
  }
  const t = diff / se;
  const df = (v1 + v2) ** 2 / (v1 ** 2 / df1 + v2 ** 2 / df2);
  return Math.max(studentTTwoSidedP(t, df), FPMIN);
}

/**
 * Two-sample Kolmogorov–Smirnov test p-value, using the asymptotic
 * distribution with Stephens' (1970) finite-sample correction
 * λ = (√nₑ + 0.12 + 0.11/√nₑ)·D.
 */
export function twoSampleKSTest(sample1: ArrayLike<number>, sample2: ArrayLike<number>): number {
  const n1 = sample1.length;
  const n2 = sample2.length;
  if (n1 < 2 || n2 < 2) {
    return 1;
  }
  const sorted1 = Float64Array.from(sample1).sort();
  const sorted2 = Float64Array.from(sample2).sort();
  let i = 0;
  let j = 0;
  let maxDistance = 0;
  while (i < n1 && j < n2) {
    const value = Math.min(sorted1[i], sorted2[j]);
    while (i < n1 && sorted1[i] <= value) {
      i += 1;
    }
    while (j < n2 && sorted2[j] <= value) {
      j += 1;
    }
    maxDistance = Math.max(maxDistance, Math.abs(i / n1 - j / n2));
  }
  const ne = (n1 * n2) / (n1 + n2);
  const lambda = (Math.sqrt(ne) + 0.12 + 0.11 / Math.sqrt(ne)) * maxDistance;
  return kolmogorovSF(lambda);
}

/** Median of `values` (not modified). Returns NaN for an empty input. */
export function median(values: ArrayLike<number>): number {
  return medianInPlace(Float64Array.from(values));
}

/** Median of `values`, which are sorted ascending in place. Returns NaN for an empty input. */
export function medianInPlace(values: Float64Array): number {
  return sortedMedian(values.sort());
}

/** Median of values already sorted ascending. Returns NaN for an empty input. */
export function sortedMedian(sorted: ArrayLike<number>): number {
  const n = sorted.length;
  if (n === 0) {
    return NaN;
  }
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Median gap between consecutive values of ascending `x`. Returns NaN below two values. */
export function medianSpacing(x: ArrayLike<number>): number {
  const gaps = new Float64Array(Math.max(x.length - 1, 0));
  for (let i = 1; i < x.length; i += 1) {
    gaps[i - 1] = x[i] - x[i - 1];
  }
  return medianInPlace(gaps);
}

/**
 * Robust scale estimate: 1.4826 × median absolute deviation, the
 * consistency-scaled MAD that estimates σ under normality.
 */
export function robustScale(values: ArrayLike<number>, center: number): number {
  const deviations = new Float64Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    deviations[i] = Math.abs(values[i] - center);
  }
  return 1.4826 * medianInPlace(deviations);
}

/** Arithmetic mean of `values`, summed in index order. */
export function mean(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
  }
  return sum / values.length;
}
