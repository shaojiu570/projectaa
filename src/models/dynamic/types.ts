export interface AlgorithmConfig {
  id: string;
  name: string;
  enabled: boolean;
  weight: number;
}

export interface TypeAlgorithm {
  id: string;
  weight: number;
  hitRate?: number;
  hitCount?: number;
  totalCount?: number;
}

/** 融合方式：probability 加权 = 按概率加权平均；rank = 排名（Borda）融合 */
export type FusionMode = 'weighted' | 'rank';

export interface PredictionTypeConfig {
  id: string;
  name: string;
  enabled: boolean;
  resultCount: number;
  selectedAlgorithms: TypeAlgorithm[];
  categories: string[];
  numberRanges: number[][];
  isBuiltin: boolean;
  autoWeight: boolean;
  topN?: number;
  fusionMode?: FusionMode;
}

/** 主码/辅码分层快照（按历史排名槽位统计，仅用于人工查看，不影响预测与推送） */
export interface SlotTiersSnapshot {
  enabled: boolean;       // 当期是否满足分层条件
  primary: number[];      // 主码号码
  secondary: number[];    // 辅码号码
  removedSlots: number[]; // 剔除的冷槽位（0-based）
  coveragePrimary: number;   // 主码覆盖的历史特码命中比例
  coverageSecondary: number; // 辅码覆盖的历史特码命中比例
  drawn: number;          // 统计所用的已开奖样本期数
  totalHits: number;      // 历史特码命中总次数
  reason?: string;        // 说明文案
}

export interface DynamicPredictionRecord {
  id: string;
  timestamp: string;
  issue: string;
  date: string;
  typeResults: { typeId: string; typeName: string; categories: { category: string; probability: number }[] }[];
  finalNumbers: { number: number; probability: number }[];
  typeHits?: { typeId: string; actualCategory: string; algorithmResults: { algoId: string; rank: number }[] }[];
  slotTiers?: SlotTiersSnapshot;
}
