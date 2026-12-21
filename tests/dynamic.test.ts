import { describe, it, expect } from 'vitest';
import {
  computeTopN,
  getTypeMapper,
  runPrediction,
  PREDEFINED_ALGOS,
  BUILTIN_TYPES,
} from '../src/models/dynamic/index';
import { autoTuneWeightsV2 } from '../src/engine/weight';
import type { PredictionTypeConfig } from '../src/models/dynamic/types';
import { makeData } from './fixtures';

function makeTypes(): PredictionTypeConfig[] {
  const counts: Record<string, number> = { number: 30, tail: 8, head: 4, element: 4, zodiac: 9 };
  return BUILTIN_TYPES.map((b) => ({
    id: b.id,
    name: b.name,
    enabled: true,
    resultCount: counts[b.id] ?? 5,
    selectedAlgorithms: PREDEFINED_ALGOS.map((a) => ({ id: a.id, weight: 0.1 })),
    categories: b.categories,
    numberRanges: b.numberRanges,
    isBuiltin: true,
    autoWeight: false,
  }));
}

const globalAlgos = PREDEFINED_ALGOS.map((a) => ({ ...a, enabled: true }));

describe('computeTopN', () => {
  it('夹紧到 [1, categories.length-1]', () => {
    const base = makeTypes()[0]; // number, 49 类
    expect(computeTopN({ ...base, resultCount: 30 })).toBe(30);
    expect(computeTopN({ ...base, resultCount: 999 })).toBe(48);
    expect(computeTopN({ ...base, resultCount: 0 })).toBe(1);
  });
});

describe('getTypeMapper', () => {
  it('号码类映射 special 字符串', () => {
    const t = makeTypes().find((x) => x.id === 'number')!;
    expect(getTypeMapper(t)({ issue: 'x', date: '2024-01-01', normals: [], special: 7 })).toBe('7');
  });
  it('尾数类映射个位', () => {
    const t = makeTypes().find((x) => x.id === 'tail')!;
    expect(getTypeMapper(t)({ issue: 'x', date: '2024-01-01', normals: [], special: 37 })).toBe('7');
  });
});

describe('runPrediction', () => {
  const data = makeData(120);
  const types = makeTypes();
  const seed =
    data[data.length - 1].issue
      .split('')
      .reduce((a, c) => a * 31 + c.charCodeAt(0), 0) & 0x7fffffff;

  it('确定性：相同输入输出一致', () => {
    const a = runPrediction(data, seed, globalAlgos, types);
    const b = runPrediction(data, seed, globalAlgos, types);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('每类型返回不超过 resultCount 个类别，finalNumbers 覆盖 49 码且降序', () => {
    const r = runPrediction(data, seed, globalAlgos, types);
    expect(r.typeResults.length).toBe(types.length);
    r.typeResults.forEach((tr, i) => {
      expect(tr.categories.length).toBeLessThanOrEqual(types[i].resultCount);
      expect(tr.categories.reduce((s, c) => s + c.probability, 0)).toBeGreaterThan(0);
    });
    expect(r.finalNumbers.length).toBe(49);
    for (let i = 1; i < r.finalNumbers.length; i++) {
      expect(r.finalNumbers[i - 1].probability).toBeGreaterThanOrEqual(
        r.finalNumbers[i].probability,
      );
    }
  });
});

describe('autoTuneWeightsV2', () => {
  it('样本不足时原样返回（updated=false）', () => {
    const types = makeTypes().map((t) => ({ ...t, autoWeight: true }));
    const r = autoTuneWeightsV2(types, makeData(10));
    expect(r.result.updated).toBe(false);
    expect(r.types).toBe(types);
  });

  it('对 autoWeight=true 类型调权并归一化，其它类型不变', () => {
    const types = makeTypes().map((t) => ({ ...t, autoWeight: t.id === 'number' }));
    const beforeTail = types.find((t) => t.id === 'tail')!.selectedAlgorithms;
    const r = autoTuneWeightsV2(types, makeData(120));
    const number = r.types.find((t) => t.id === 'number')!;
    const sum = number.selectedAlgorithms.reduce((s, a) => s + a.weight, 0);
    expect(sum).toBeGreaterThan(0.9);
    expect(sum).toBeLessThanOrEqual(1.01);
    expect(r.types.find((t) => t.id === 'tail')!.selectedAlgorithms).toEqual(beforeTail);
  });
});

describe('rank 融合（fusionMode）', () => {
  const globalAlgos2 = PREDEFINED_ALGOS.map((a) => ({ ...a, enabled: true }));
  const types = makeTypes().map((t) =>
    t.id === 'tail' ? { ...t, fusionMode: 'rank' as const } : t,
  );

  it('排名融合仍产出确定性概率且排序降序', () => {
    const data = makeData(80);
    const seed = 123;
    const a = runPrediction(data, seed, globalAlgos2, types);
    const b = runPrediction(data, seed, globalAlgos2, types);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    a.typeResults.forEach((tr) => {
      tr.categories.forEach((c) => {
        expect(Number.isFinite(c.probability)).toBe(true);
        expect(c.probability).toBeGreaterThan(0);
      });
    });
  });

  it('resultCount 夹紧后调权不再退化为全 1（head/resultCount=4 共 5 类）', () => {
    const t2 = makeTypes().map((t) =>
      t.id === 'head'
        ? { ...t, autoWeight: true, resultCount: 5 }
        : { ...t, autoWeight: false },
    );
    const r = autoTuneWeightsV2(t2, makeData(120));
    const head = r.types.find((t) => t.id === 'head')!;
    const rates = head.selectedAlgorithms
      .map((sa) => r.result.updates.find((u) => u.algorithmId === sa.id)?.hitRate ?? 0);
    expect(Math.max(...rates)).toBeLessThan(1);
  });
});
import { wilsonInterval } from '../src/engine/backtest/confidence';

describe('wilsonInterval', () => {
  it('命中次数/样本总数正确，上下界包含点估计且落在 [0,1]', () => {
    const ci = wilsonInterval(7, 100);
    expect(ci).not.toBeNull();
    if (!ci) return;
    expect(ci.rate).toBeCloseTo(0.07);
    expect(ci.lower).toBeGreaterThanOrEqual(0);
    expect(ci.upper).toBeLessThanOrEqual(1);
    expect(ci.lower).toBeLessThan(ci.rate);
    expect(ci.upper).toBeGreaterThan(ci.rate);
  });

  it('小样本/零命中时仍给出有意义区间；total<=0 返回 null', () => {
    const zero = wilsonInterval(0, 5);
    expect(zero).not.toBeNull();
    expect(zero!.upper).toBeGreaterThan(0);
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(wilsonInterval(3, -1)).toBeNull();
  });
});
