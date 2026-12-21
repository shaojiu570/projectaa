import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { makeData } from './fixtures';

const require = createRequire(import.meta.url);
const predictor: any = require('../scripts/predictor/predictor.cjs');
const models: any = require('../scripts/predictor/models.cjs');

const ALGO_IDS = [
  'hot', 'cold', 'cycle', 'markov', 'ma', 'condProb', 'bayes', 'apriori',
  'rf', 'xgboost', 'lstm', 'genetic', 'rl', 'bandit',
];

function numberType(over: Record<string, unknown> = {}) {
  return {
    id: 'number',
    name: '号码类',
    enabled: true,
    resultCount: 30,
    autoWeight: false,
    isBuiltin: true,
    categories: Array.from({ length: 49 }, (_, i) => String(i + 1)),
    numberRanges: Array.from({ length: 49 }, (_, i) => [i + 1]),
    selectedAlgorithms: ALGO_IDS.map((id) => ({ id, weight: 0.1 })),
    ...over,
  };
}

function toScriptData(records: ReturnType<typeof makeData>) {
  return records.map((d) => ({
    issue: d.issue,
    date: d.date,
    special: d.special,
    normals: d.normals,
  }));
}

describe('脚本夹紧函数', () => {
  it('clampFinalCount 夹紧到 1..49（0/非正回落 10，与前端 parseInt||10 一致）', () => {
    expect(predictor.clampFinalCount(0)).toBe(10);
    expect(predictor.clampFinalCount(-5)).toBe(10);
    expect(predictor.clampFinalCount(10)).toBe(10);
    expect(predictor.clampFinalCount(999)).toBe(49);
  });

  it('clampResultCount 夹紧到 1..分类数', () => {
    expect(predictor.clampResultCount({ categories: ['a', 'b', 'c'], resultCount: 0 })).toBe(1);
    expect(predictor.clampResultCount({ categories: ['a', 'b', 'c'], resultCount: 99 })).toBe(3);
    expect(predictor.clampResultCount({ categories: ['a', 'b', 'c'], resultCount: 2 })).toBe(2);
  });
});

describe('脚本 autoTuneWeightsV2', () => {
  it('样本不足时返回原 types（updated=false）', () => {
    const r = models.autoTuneWeightsV2([numberType({ autoWeight: true })], []);
    expect(r.result.updated).toBe(false);
  });

  it('autoWeight=true 类型调权后权重归一化', () => {
    const data = toScriptData(makeData(120));
    const r = models.autoTuneWeightsV2([numberType({ autoWeight: true })], data);
    expect(r.result.updated).toBe(true);
    const sum = r.types[0].selectedAlgorithms.reduce((s: number, a: any) => s + a.weight, 0);
    expect(sum).toBeGreaterThan(0.9);
    expect(sum).toBeLessThanOrEqual(1.01);
  });
});

describe('脚本 runPrediction', () => {
  it('确定性：相同输入输出一致', () => {
    const data = toScriptData(makeData(80));
    const types = [numberType({ resultCount: 10 })];
    const a = predictor.runPrediction(data, 10, types, { useAutoWeight: false });
    const b = predictor.runPrediction(data, 10, types, { useAutoWeight: false });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.finalNumbers.length).toBe(10);
    expect(a.typeResults.length).toBe(1);
  });
});
