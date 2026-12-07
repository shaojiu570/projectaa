/**
 * 六合彩预测系统 - 模型算法
 * 基于 release34 程序逻辑
 */

const { buildTypeMapper, GENERIC_ALGO_NAMES } = require('./constants.cjs');
const { seededRandom } = require('./utils.cjs');

/**
 * 全量历史 + 指数衰减计数：覆盖所有开奖记录，但越近的期数权重越高。
 * 半衰期约 34 期（decay=0.98），既充分利用全部历史，又不被远古数据稀释。
 */
function weightedCounts(cats, data, getCat, decay = 0.98) {
  const counts = {};
  cats.forEach(c => counts[c] = 0);
  const n = data.length;
  for (let i = 0; i < n; i++) {
    const w = Math.pow(decay, n - 1 - i);
    const c = getCat(data[i]);
    counts[c] = (counts[c] || 0) + w;
  }
  return counts;
}

function runGenericAlgo(algoId, cats, getCat, data, seed) {
  const init = () => { const p = {}; cats.forEach(c => p[c] = 0); return p; };
  const norm = (p) => { const s = Object.values(p).reduce((a, b) => a + b, 0) || 1; cats.forEach(c => p[c] /= s); return p; };
  const rngOf = (k) => seededRandom(seed + k);

  switch (algoId) {
    case 'hot': {
      const rng = rngOf(1), p = init();
      const counts = weightedCounts(cats, data, getCat);
      const mf = Math.max(...Object.values(counts), 1);
      cats.forEach(c => p[c] = (counts[c] / mf) * 0.9 + rng() * 0.1);
      return norm(p);
    }
    case 'cold': {
      const rng = rngOf(2), p = init();
      const last = {}; cats.forEach(c => last[c] = -1);
      for (let i = data.length - 1; i >= 0; i--) {
        const c = getCat(data[i]);
        if (last[c] === -1) last[c] = i;
        if (Object.values(last).every(v => v !== -1)) break;
      }
      const n = data.length;
      const mg = Math.max(...cats.map(c => last[c] === -1 ? n : n - last[c]), 1);
      cats.forEach(c => { const g = last[c] === -1 ? n : n - last[c]; p[c] = (g / mg) * 0.6 + rng() * 0.15; });
      return norm(p);
    }
    case 'cycle': {
      const rng = rngOf(3), p = init();
      const n = data.length;
      cats.forEach(c => {
        const pos = [];
        for (let i = n - 1; i >= 0; i--) {
          if (getCat(data[i]) === c) { pos.push(i); if (pos.length >= 8) break; }
        }
        pos.reverse();
        if (pos.length >= 2) {
          const gaps = []; for (let i = 1; i < pos.length; i++) gaps.push(pos[i] - pos[i - 1]);
          const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
          const sl = n - 1 - pos[pos.length - 1];
          if (Math.abs(sl - avg) <= 3) p[c] += 0.5; else if (sl > avg) p[c] += 0.3;
        } else if (pos.length === 1) { p[c] += 0.2; }
        p[c] += rng() * 0.05;
      });
      return norm(p);
    }
    case 'markov': {
      if (data.length < 2) { const p = init(); cats.forEach(c => p[c] = 1 / cats.length); return p; }
      const rng = rngOf(4), p = init();
      const trans = {}; cats.forEach(c => { trans[c] = {}; cats.forEach(c2 => trans[c][c2] = 0); });
      for (let i = 1; i < data.length; i++) { const a = getCat(data[i - 1]); const b = getCat(data[i]); if (trans[a]) trans[a][b] = (trans[a][b] || 0) + 1; }
      const last = getCat(data[data.length - 1]);
      if (trans[last]) {
        const total = Object.values(trans[last]).reduce((a, b) => a + b, 0);
        if (total > 0) cats.forEach(c => p[c] = (trans[last][c] || 0) / total * 0.8 + rng() * 0.2);
        else cats.forEach(c => p[c] = 1 / cats.length);
      } else cats.forEach(c => p[c] = 1 / cats.length);
      return norm(p);
    }
    case 'ma': {
      const rng = rngOf(5), p = init();
      const recent = data.slice(-30);
      const weights = [0.5, 0.3, 0.2];
      recent.forEach((d, i) => {
        const ci = recent.length - 1 - i;
        if (ci < weights.length) { const c = getCat(d); p[c] = (p[c] || 0) + weights[ci]; }
      });
      cats.forEach(c => p[c] = (p[c] || 0) + rng() * 0.1);
      return norm(p);
    }
    case 'condProb': {
      const rng = rngOf(6), p = init();
      const counts = weightedCounts(cats, data, getCat);
      const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
      cats.forEach(c => p[c] = ((counts[c] || 0) / total) * 0.7 + rng() * 0.3);
      return norm(p);
    }
    case 'bayes': {
      const rng = rngOf(7), p = init();
      const prior = weightedCounts(cats, data, getCat);
      const pt = Object.values(prior).reduce((a, b) => a + b, 0) || 1;
      const last = data.length > 1 ? getCat(data[data.length - 2]) : '';
      if (last) {
        const cond = {}; cats.forEach(c => cond[c] = 0);
        for (let i = 1; i < data.length; i++) {
          if (getCat(data[i - 1]) === last) { const c = getCat(data[i]); cond[c] = (cond[c] || 0) + 1; }
        }
        const ct = Object.values(cond).reduce((a, b) => a + b, 0) || 1;
        cats.forEach(c => p[c] = ((cond[c] || 0) / ct) * 0.6 + ((prior[c] || 0) / pt) * 0.3 + rng() * 0.1);
      } else {
        cats.forEach(c => p[c] = ((prior[c] || 0) / pt) * 0.7 + rng() * 0.3);
      }
      return norm(p);
    }
    case 'apriori': {
      const rng = rngOf(8), p = init();
      const pairs = {}; cats.forEach(c => { pairs[c] = {}; cats.forEach(c2 => pairs[c][c2] = 0); });
      for (let i = 2; i < data.length; i++) {
        const a = getCat(data[i - 2]); const b = getCat(data[i - 1]);
        if (pairs[a]) pairs[a][b] = (pairs[a][b] || 0) + 1;
      }
      if (data.length >= 2) {
        const lastTwo = getCat(data[data.length - 2]);
        if (pairs[lastTwo]) {
          const total = Object.values(pairs[lastTwo]).reduce((a, b) => a + b, 0) || 1;
          cats.forEach(c => p[c] = ((pairs[lastTwo][c] || 0) / total) * 0.7 + rng() * 0.3);
        }
      }
      if (Object.values(p).every(v => v === 0)) cats.forEach(c => p[c] = 1 / cats.length);
      return norm(p);
    }
    case 'rf': {
      const rng = rngOf(9), p = init();
      const recent = data.slice(-300);
      for (let tree = 0; tree < 10; tree++) {
        const tSeed = seededRandom(seed + 100 + tree);
        const sample = [...Array(30)].map(() => recent[Math.floor(tSeed() * recent.length)]).filter(Boolean);
        const votes = {}; cats.forEach(c => votes[c] = 0);
        sample.forEach(d => { const c = getCat(d); votes[c] = (votes[c] || 0) + 1; });
        cats.forEach(c => p[c] += (votes[c] || 0) / sample.length);
      }
      cats.forEach(c => p[c] = p[c] / 10 * 0.7 + rng() * 0.3);
      return norm(p);
    }
    case 'xgboost': {
      const rng = rngOf(10), p = init();
      const recent = data.slice(-300);
      for (let boost = 0; boost < 5; boost++) {
        const bSeed = seededRandom(seed + 200 + boost);
        const residuals = {}; cats.forEach(c => residuals[c] = 0);
        const sample = [...Array(20)].map(() => recent[Math.floor(bSeed() * recent.length)]).filter(Boolean);
        sample.forEach(d => { const c = getCat(d); residuals[c] = (residuals[c] || 0) + 1; });
        cats.forEach(c => p[c] += ((residuals[c] || 0) / sample.length) * (0.5 + bSeed() * 0.3));
      }
      cats.forEach(c => p[c] = p[c] / 5 + rng() * 0.1);
      return norm(p);
    }
    case 'lstm': {
      const rng = rngOf(11), p = init();
      const recent = data.slice(-60);
      const sequence = [];
      for (let i = 0; i < recent.length; i++) {
        const step = {}; cats.forEach(c => step[c] = 0);
        const c = getCat(recent[i]); step[c] = 1;
        sequence.push(step);
      }
      const lookback = 10;
      if (sequence.length > lookback) {
        const input = sequence.slice(-lookback);
        const weights = [0.3, 0.2, 0.15, 0.1, 0.08, 0.06, 0.04, 0.03, 0.02, 0.02];
        cats.forEach(c => {
          let sum = 0; input.forEach((s, idx) => { if (idx < weights.length) sum += (s[c] || 0) * weights[idx]; });
          p[c] = sum * 0.6 + rng() * 0.4;
        });
      } else cats.forEach(c => p[c] = 1 / cats.length);
      return norm(p);
    }
    case 'genetic': {
      const rng = rngOf(12), p = init();
      const recent = data.slice(-200);
      const popSize = 10;
      const pop = [];
      for (let i = 0; i < popSize; i++) {
        const gSeed = seededRandom(seed + 300 + i);
        const ind = {}; cats.forEach(c => ind[c] = gSeed());
        const s = Object.values(ind).reduce((a, b) => a + b, 0) || 1; cats.forEach(c => ind[c] /= s);
        pop.push(ind);
      }
      for (let gen = 0; gen < 5; gen++) {
        const fitness = pop.map(ind => {
          let score = 0; recent.forEach(d => { const c = getCat(d); score += ind[c] || 0; });
          return score / recent.length;
        });
        const bestIdx = fitness.indexOf(Math.max(...fitness));
        const best = pop[bestIdx];
        cats.forEach(c => p[c] += best[c] || 0);
        for (let i = 0; i < popSize; i++) {
          const mSeed = seededRandom(seed + 400 + gen * 10 + i);
          cats.forEach(c => pop[i][c] = (best[c] || 0) * 0.8 + mSeed() * 0.2);
          const s = Object.values(pop[i]).reduce((a, b) => a + b, 0) || 1; cats.forEach(c => pop[i][c] /= s);
        }
      }
      cats.forEach(c => p[c] = p[c] / 5 + rng() * 0.05);
      return norm(p);
    }
    case 'rl': {
      const rng = rngOf(13), p = init();
      const recent = data.slice(-200);
      const qValues = {}; cats.forEach(c => qValues[c] = rng());
      const lr = 0.1; const discount = 0.9;
      for (let i = 1; i < recent.length; i++) {
        const state = getCat(recent[i - 1]);
        const reward = 1;
        if (qValues[state] != null) qValues[state] = qValues[state] + lr * (reward + discount * Math.max(...cats.map(c => qValues[c])) - qValues[state]);
      }
      const expQ = cats.map(c => Math.exp(qValues[c] || 0));
      const sumExp = expQ.reduce((a, b) => a + b, 0) || 1;
      cats.forEach((c, i) => p[c] = (expQ[i] / sumExp) * 0.7 + rng() * 0.3);
      return norm(p);
    }
    case 'bandit': {
      const rng = rngOf(14), p = init();
      const counts = {}; cats.forEach(c => counts[c] = 0);
      const rewards = {}; cats.forEach(c => rewards[c] = 0);
      const n = data.length;
      for (let i = 0; i < n; i++) {
        const w = Math.pow(0.98, n - 1 - i);
        const c = getCat(data[i]); counts[c] = (counts[c] || 0) + w;
        if (i > 0) { const prev = getCat(data[i - 1]); if (c === prev) rewards[prev] = (rewards[prev] || 0) + w; }
      }
      cats.forEach(c => {
        const avg = counts[c] ? ((rewards[c] || 0) / counts[c]) : 0;
        const bonus = Math.sqrt(2 * Math.log(n) / (counts[c] || 1));
        p[c] = avg + bonus + rng() * 0.1;
      });
      return norm(p);
    }
    default:
      return init();
  }
}

/**
 * 任意类型预测模型（统一模型库 = 全部通用算法）
 * 由类型定义的 categories + numberRanges 驱动，兼容号码/生肖/头/尾/五行/自定义类型
 */
function simulateTypeModel(id, type, data, baseSeed) {
  const cats = type.categories || [];
  const getCat = buildTypeMapper(type);
  const probs = {};
  cats.forEach(c => probs[c] = 0);
  Object.assign(probs, runGenericAlgo(id, cats, getCat, data, baseSeed));
  const total = Object.values(probs).reduce((a, b) => a + b, 0) || 1;
  cats.forEach(c => probs[c] = probs[c] / total);
  return probs;
}

/**
 * ============ V2.0 自动调权（与前端 src/engine/weight/autoWeight.ts 完全一致） ============
 * - Bayesian 后验均值替代频率
 * - 权重平滑防止剧烈变化
 * - 仅使用 OOS 结果
 * - 最小样本量控制
 */

const DEFAULT_AUTO_WEIGHT_CONFIG = {
  enabled: true,
  minSamples: 20,
  updateInterval: 5,
  learningRate: 0.2,
  smoothingFactor: 0.8,
  maxWeight: 0.5,
  minWeight: 0.03,
};

/** Beta(1,1) prior -> posterior = (hits+1)/(total+2) */
function bayesianPosteriorMean(hits, total, priorAlpha = 1, priorBeta = 1) {
  const posteriorAlpha = priorAlpha + hits;
  const posteriorBeta = priorBeta + (total - hits);
  return posteriorAlpha / (posteriorAlpha + posteriorBeta);
}

/** 权重平滑: new = old*(1-a) + est*a */
function smoothWeight(oldWeight, estimatedWeight, alpha) {
  return oldWeight * (1 - alpha) + estimatedWeight * alpha;
}

/** OOS 评估单个算法（对齐前端 evaluateAlgorithmOOS，同 seed、Top resultCount 命中） */
function evaluateAlgorithmOOS(data, type, algoId, lookback = 30) {
  const getCat = buildTypeMapper(type);
  const categories = type.categories || [];

  if (!GENERIC_ALGO_NAMES[algoId] || !data || data.length < lookback + 5) {
    return { hitRate: 0, sampleSize: 0 };
  }

  // 调权目标 = TopN 范围命中，N 夹紧到 [1, 分类数-1]（与前端 computeTopN 一致）
  const topN = Math.max(1, Math.min(type.resultCount || 1, Math.max(1, categories.length - 1)));

  let hits = 0;
  let total = 0;

  for (let i = data.length - lookback; i < data.length; i++) {
    const trainData = data.slice(0, i);
    if (trainData.length < 5) continue;

    const lastRec = trainData[trainData.length - 1];
    const seed = String((lastRec && (lastRec.issue || lastRec.Issue)) || '0')
      .split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 0) & 0x7fffffff;

    const probs = runGenericAlgo(algoId, categories, getCat, trainData, seed);
    const sorted = categories
      .map(c => ({ category: c, probability: probs[c] || 0 }))
      .sort((a, b) => b.probability - a.probability);

    const predicted = sorted.slice(0, topN).map(s => s.category);
    const actual = getCat(data[i]);
    if (predicted.includes(actual)) hits++;
    total++;
  }

  return { hitRate: total > 0 ? hits / total : 0, sampleSize: total };
}

/**
 * V2.0 自动调权主函数（返回 { types, result }，与前端 autoTuneWeightsV2 完全一致）
 * 仅对 enabled && autoWeight 的类型生效。
 */
function autoTuneWeightsV2(types, data, config = {}, opts = {}) {
  const cfg = Object.assign({}, DEFAULT_AUTO_WEIGHT_CONFIG, config);
  const print = !!opts.print;

  if (!cfg.enabled || !data || data.length < cfg.minSamples) {
    return {
      types,
      result: {
        updated: false,
        updates: [],
        totalSamples: (data || []).length,
        reason: (!data || data.length < cfg.minSamples)
          ? `样本不足: ${(data || []).length}/${cfg.minSamples}`
          : '自动调权已禁用',
      },
    };
  }

  const updates = [];

  const updatedTypes = types.map(type => {
    if (!type || !type.enabled || !type.autoWeight) return type;

    const enabledAlgos = (type.selectedAlgorithms || []).filter(sa => sa && GENERIC_ALGO_NAMES[sa.id]);
    if (enabledAlgos.length === 0) return type;

    const evaluations = enabledAlgos.map(sa => {
      const ev = evaluateAlgorithmOOS(data, type, sa.id, 30);
      return {
        algoId: sa.id,
        oldWeight: sa.weight,
        hitRate: ev.hitRate,
        sampleSize: ev.sampleSize,
        posteriorMean: bayesianPosteriorMean(Math.round(ev.hitRate * ev.sampleSize), ev.sampleSize),
      };
    });

    const totalPosterior = evaluations.reduce((s, e) => s + e.posteriorMean, 0) || 1;

    const newAlgos = evaluations.map(e => {
      const estimatedWeight = e.posteriorMean / totalPosterior;
      const smoothedWeight = smoothWeight(e.oldWeight, estimatedWeight, cfg.smoothingFactor);
      const clampedWeight = Math.max(cfg.minWeight, Math.min(cfg.maxWeight, smoothedWeight));

      updates.push({
        algorithmId: e.algoId,
        oldWeight: e.oldWeight,
        newWeight: clampedWeight,
        posteriorMean: e.posteriorMean,
        hitRate: e.hitRate,
        sampleSize: e.sampleSize,
      });

      return { id: e.algoId, weight: parseFloat(clampedWeight.toFixed(2)) };
    });

    const totalW = newAlgos.reduce((s, a) => s + a.weight, 0);
    const normalized = totalW > 0
      ? newAlgos.map(a => ({ ...a, weight: parseFloat((a.weight / totalW).toFixed(2)) }))
      : newAlgos;

    if (print) {
      console.log(`  ⚖️  [${type.name || type.id}] 自动调权(V2)：`);
      normalized.forEach(a => {
        const e = evaluations.find(x => x.algoId === a.id) || {};
        const rate = e.hitRate != null ? `${(e.hitRate * 100).toFixed(1)}%` : '-';
        console.log(`    · ${String(a.id).padEnd(10)} 权重 ${a.weight.toFixed(2)}  (OOS命中 ${rate} 样本${e.sampleSize || 0} 后验${e.posteriorMean != null ? e.posteriorMean.toFixed(3) : '-'})`);
      });
    }

    return { ...type, selectedAlgorithms: normalized };
  });

  return {
    types: updatedTypes,
    result: { updated: updates.length > 0, updates, totalSamples: data.length },
  };
}

module.exports = {
  runGenericAlgo,
  simulateTypeModel,
  DEFAULT_AUTO_WEIGHT_CONFIG,
  bayesianPosteriorMean,
  smoothWeight,
  evaluateAlgorithmOOS,
  autoTuneWeightsV2,
};
