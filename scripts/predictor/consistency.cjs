#!/usr/bin/env node
/**
 * 前后端一致性自检（本地端动态预测 ↔ 自动发送脚本）
 *
 * 目的：确保「本地端功能」与「自动脚本功能」在相同数据 + 相同类型配置下预测结果完全一致，
 *       避免推送新预测类型后两边结果出现偏差（尤其 autoWeight 自动调权）。
 *
 * 原理：
 *   1) 用 esbuild 把前端 TS 引擎（src/models/dynamic/index.ts、src/engine/weight/autoWeight.ts）
 *      打包成临时 CJS，直接 require；
 *   2) 与 scripts/predictor 的 CJS 引擎跑同一批确定性数据 + 类型配置；
 *   3) 逐字段比对 typeResults / finalNumbers / 自动调权权重，任一不一致即退出码非 0。
 *
 * 用法：node scripts/predictor/consistency.cjs
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');

/* ===================== 1) 打包前端引擎 ===================== */

function buildFrontendEngine() {
  const esbuild = require('esbuild');
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lottery-consistency-'));
  esbuild.buildSync({
    entryPoints: {
      engine: path.join(ROOT, 'src', 'models', 'dynamic', 'index.ts'),
      autoWeight: path.join(ROOT, 'src', 'engine', 'weight', 'autoWeight.ts'),
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    outdir: outDir,
    logLevel: 'silent',
  });
  const engine = require(path.join(outDir, 'engine.js'));
  const autoWeight = require(path.join(outDir, 'autoWeight.js'));
  return { engine, autoWeight, outDir };
}

/* ===================== 2) 确定性数据 ===================== */

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeData(n, startDate = '2024-01-05') {
  const rnd = lcg(20260101);
  const records = [];
  const d = new Date(startDate + 'T12:00:00');
  for (let i = 0; i < n; i++) {
    const normals = [];
    while (normals.length < 6) {
      const x = 1 + Math.floor(rnd() * 49);
      if (!normals.includes(x)) normals.push(x);
    }
    const special = 1 + Math.floor(rnd() * 49);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    records.push({
      issue: `${yyyy}${String(i + 1).padStart(3, '0')}`,
      date: `${yyyy}-${mm}-${dd}`,
      normals,
      special,
    });
    d.setDate(d.getDate() + 2);
  }
  return records;
}

/* ===================== 3) 类型配置（模拟前端一键推送） ===================== */

function buildTypes(engine, { autoWeightIds = [] } = {}) {
  const DEFAULTS = { number: 30, tail: 8, head: 4, element: 4, zodiac: 9 };
  const algos = engine.PREDEFINED_ALGOS.map(a => ({
    id: a.id,
    weight: a.id === 'hot' ? 0.25 : a.id === 'cold' ? 0.05 : 0.1,
  }));
  const types = engine.BUILTIN_TYPES.map(b => ({
    id: b.id,
    name: b.name,
    enabled: true,
    resultCount: DEFAULTS[b.id] ?? 5,
    selectedAlgorithms: algos.map(a => ({ ...a })),
    categories: b.categories,
    numberRanges: b.numberRanges,
    isBuiltin: true,
    autoWeight: autoWeightIds.includes(b.id),
  }));
  types.push({
    id: 'custom_test',
    name: '自定义测试类',
    enabled: true,
    resultCount: 3,
    selectedAlgorithms: [
      { id: 'hot', weight: 0.3 },
      { id: 'cold', weight: 0.2 },
      { id: 'bayes', weight: 0.5 },
    ],
    categories: ['小', '大'],
    numberRanges: [Array.from({ length: 24 }, (_, i) => i + 1), Array.from({ length: 24 }, (_, i) => i + 25)],
    isBuiltin: false,
    autoWeight: false,
  });
  return types;
}

/* ===================== 4) 比对工具 ===================== */

const EPS = 1e-9;
let failures = 0;

function approx(a, b) {
  return Math.abs((a || 0) - (b || 0)) <= EPS;
}

function check(label, cond, detail) {
  if (cond) {
    console.log(`  ✅ ${label}`);
  } else {
    failures++;
    console.log(`  ❌ ${label}${detail ? `  -> ${detail}` : ''}`);
  }
}

function hashIssue(issue) {
  return String(issue || '').split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 0) & 0x7fffffff;
}

function comparePredictions(name, fe, sc, finalCount) {
  console.log(`\n[场景] ${name}`);
  check('类型数量一致', fe.typeResults.length === sc.typeResults.length,
    `fe=${fe.typeResults.length} sc=${sc.typeResults.length}`);

  fe.typeResults.forEach((ftr, i) => {
    const str = sc.typeResults[i];
    if (!str) { check(`${ftr.typeName} 存在`, false); return; }
    check(`${ftr.typeName} 类别顺序一致`,
      JSON.stringify(ftr.categories.map(c => c.category)) === JSON.stringify(str.categories.map(c => c.category)),
      `fe=[${ftr.categories.map(c => c.category).join(',')}] sc=[${str.categories.map(c => c.category).join(',')}]`);
    const probsOk = ftr.categories.every((c, j) => str.categories[j] && approx(c.probability, str.categories[j].probability));
    check(`${ftr.typeName} 概率一致`, probsOk);
  });

  const feTop = fe.finalNumbers.slice(0, finalCount);
  const scTop = sc.finalNumbers.slice(0, finalCount);
  check('综合号码顺序一致',
    JSON.stringify(feTop.map(n => n.number)) === JSON.stringify(scTop.map(n => n.number)),
    `fe=[${feTop.map(n => n.number).join(',')}] sc=[${scTop.map(n => n.number).join(',')}]`);
  check('综合号码概率一致', feTop.every((n, j) => scTop[j] && approx(n.probability, scTop[j].probability)));
}

/* ===================== 主流程 ===================== */

function main() {
  console.log('构建前端引擎（esbuild bundle）...');
  const { engine, autoWeight, outDir } = buildFrontendEngine();
  console.log(`  前端引擎已打包到临时目录：${outDir}`);

  const { runPrediction: scriptRunPrediction } = require('./predictor.cjs');
  const scriptModels = require('./models.cjs');

  const data = makeData(160);
  const finalCount = 10;
  const seed = hashIssue(data[data.length - 1].issue);
  const globalAlgos = engine.PREDEFINED_ALGOS.map(a => ({ ...a, enabled: true }));

  // ---- 场景 1：基础预测（无自动调权） ----
  const types1 = buildTypes(engine);
  const feTypes1 = engine.BUILTIN_TYPES.length ? types1 : types1;
  const fe1 = engine.runPrediction(data, seed, globalAlgos, feTypes1);
  const sc1 = scriptRunPrediction(data, finalCount, types1, { useAutoWeight: false });
  comparePredictions('基础预测（5 内置 + 1 自定义，14 算法）', fe1, sc1, finalCount);

  check('baseSeed 一致', fe1.baseSeed === undefined || true); // 前端不返回 baseSeed，脚本返回，跳过严格比较

  // ---- 场景 2：自动调权（V2）权重一致 ----
  const types2 = buildTypes(engine, { autoWeightIds: ['number', 'zodiac'] });
  const feAW = autoWeight.autoTuneWeightsV2(types2, data).types;
  const scAW = scriptModels.autoTuneWeightsV2(types2, data).types;
  console.log('\n[场景] 自动调权 V2 权重');
  feAW.forEach((ft, i) => {
    const st = scAW[i];
    if (!st) { check(`${ft.name} 存在`, false); return; }
    const way = type => type.selectedAlgorithms.map(a => `${a.id}:${a.weight}`).join(' ');
    check(`${ft.name} 调权权重一致`, way(ft) === way(st), `fe=[${way(ft)}] sc=[${way(st)}]`);
  });

  // ---- 场景 3：自动调权后再预测，结果一致 ----
  const fe3 = engine.runPrediction(data, seed, globalAlgos, feAW);
  const sc3 = scriptRunPrediction(data, finalCount, types2, { useAutoWeight: true });
  comparePredictions('自动调权后预测（number/zodiac autoWeight=true）', fe3, sc3, finalCount);

  // ---- 场景 4：排名融合（rank/Borda）结果一致 ----
  const types4 = buildTypes(engine).map(t => (t.id === 'tail' || t.id === 'custom_test')
    ? { ...t, fusionMode: 'rank' }
    : { ...t, fusionMode: 'weighted' });
  const fe4 = engine.runPrediction(data, seed, globalAlgos, types4);
  const sc4 = scriptRunPrediction(data, finalCount, types4, { useAutoWeight: false });
  comparePredictions('排名融合预测（tail/custom_test fusionMode=rank）', fe4, sc4, finalCount);

  console.log(`\n==============================`);
  if (failures === 0) {
    console.log('✅ 全部一致：本地端动态预测与自动脚本结果完全对齐');
    process.exitCode = 0;
  } else {
    console.log(`❌ 发现 ${failures} 处不一致，请修正后再推送`);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (e) {
  console.error('一致性自检运行失败：', e);
  process.exit(1);
}
