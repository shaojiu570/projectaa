/**
 * Wilson 置信区间
 *
 * 对「TopN 范围命中」（二项分布）给出 95% 置信区间，
 * 比“命中数/样本数 ± 直觉误差”更稳健：样本小或命中率接近 0/1 时自动加宽。
 */

export interface ConfidenceInterval {
  hits: number;
  total: number;
  /** 点估计 = hits / total */
  rate: number;
  /**
   * Wilson 下界（保守解读：低于它才敢说模型真的差）
   */
  lower: number;
  /**
   * Wilson 上界（保守解读：高于它才敢说模型真的强）
   */
  upper: number;
}

/**
 * Wilson score interval（默认 z=1.96，即 95% 置信水平）
 * total <= 0 时返回 null（无数据，不做估计）
 */
export function wilsonInterval(hits: number, total: number, z: number = 1.96): ConfidenceInterval | null {
  if (!Number.isFinite(hits) || !Number.isFinite(total) || total <= 0) return null;

  const p = Math.max(0, Math.min(1, hits / total));
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z / denom) * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));

  return {
    hits,
    total,
    rate: p,
    lower: Math.max(0, center - margin),
    upper: Math.min(1, center + margin),
  };
}

/** 格式化为「xx.x%~yy.y%」 */
export function formatConfidenceInterval(ci: ConfidenceInterval | null): string {
  if (!ci) return '--';
  return `${(ci.lower * 100).toFixed(1)}%~${(ci.upper * 100).toFixed(1)}%`;
}
