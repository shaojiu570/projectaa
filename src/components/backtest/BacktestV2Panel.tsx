/**
 * V2.0 回测面板（优化版）
 * 设计目标：个人使用友好，强调大范围号码命中率，操作简单直观
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { useData } from '../../stores/DataContext';
import { useModelLibrary } from '../../stores/ModelLibraryContext';
import { PredictionTypeConfig } from '../../models/dynamic/types';
import {
  runWalkForwardBacktest,
  getDefaultBacktestConfig,
} from '../../engine/backtest/walkForward';
import { BacktestResultV2, BacktestConfig } from '../../engine/types';
import { saveToStorage, loadFromStorage } from '../../utils/storage';
import { wilsonInterval, formatConfidenceInterval } from '../../engine/backtest/confidence';
import { ALGO_NAMES } from '../DynamicPrediction';
import {
  X, Play, BarChart3, AlertTriangle, Zap, Scale, Microscope,
  Check, ChevronDown, ChevronUp, Sparkles, ArrowRight, Target, TrendingUp,
  XCircle, History, Trash2, Eye,
} from 'lucide-react';

interface Props {
  open: boolean;
  onClose: () => void;
  types: PredictionTypeConfig[];
  onApplyWeights?: (typeId: string, bestWeights: { id: string; weight: number }[]) => void;
}

type PresetKey = 'fast' | 'standard' | 'deep';
type PresetState = PresetKey | 'custom';

const V2_HISTORY_KEY = 'lottery_backtest_v2_history';
const MAX_V2_HISTORY = 20;

export interface V2HistoryRecord {
  id: string;
  createdAt: string;
  typeId: string;
  typeName: string;
  preset: PresetState;
  typeSnapshot: PredictionTypeConfig;
  result: BacktestResultV2;
}

/** localStorage 反序列化后 Infinity 会变成 null，渲染前修正 */
function reviveResult(r: BacktestResultV2): BacktestResultV2 {
  const finite = (v: number, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    ...r,
    metrics: {
      ...r.metrics,
      hitRate: finite(r.metrics.hitRate),
      mrr: finite(r.metrics.mrr),
      logLoss: finite(r.metrics.logLoss),
      brierScore: finite(r.metrics.brierScore),
      compositeScore: finite(r.metrics.compositeScore),
    },
  };
}

const PRESETS: Record<PresetKey, {
  label: string;
  icon: React.ReactNode;
  desc: string;
  trainSize: number;
  validationSize: number;
  testSize: number;
  purgeGap: number;
  minData: number;
}> = {
  fast: {
    label: '快速模式',
    icon: <Zap className="w-4 h-4" />,
    desc: '数据要求低，速度快 · 适合快速看看方向',
    trainSize: 100,
    validationSize: 15,
    testSize: 15,
    purgeGap: 3,
    minData: 150,
  },
  standard: {
    label: '标准模式',
    icon: <Scale className="w-4 h-4" />,
    desc: '推荐使用 · 速度与准确性平衡',
    trainSize: 200,
    validationSize: 30,
    testSize: 30,
    purgeGap: 5,
    minData: 280,
  },
  deep: {
    label: '深度模式',
    icon: <Microscope className="w-4 h-4" />,
    desc: '数据充足时用 · 结果更稳定可靠',
    trainSize: 300,
    validationSize: 50,
    testSize: 50,
    purgeGap: 8,
    minData: 420,
  },
};

const BASELINE_LABELS: Record<string, string> = {
  random: '随机瞎猜',
  uniform: '均匀分布',
  historical_frequency: '全历史频率',
  recent_frequency: '近期热度',
};

function pickPreset(dataLen: number): PresetKey {
  if (dataLen >= PRESETS.deep.minData) return 'deep';
  if (dataLen >= PRESETS.standard.minData) return 'standard';
  return 'fast';
}

/** 计算"推荐N个"对应的随机概率（用于对比） */
function randomHitRate(k: number, total: number): number {
  return k / total;
}

export default function BacktestV2Panel({ open, onClose, types, onApplyWeights }: Props) {
  const { data } = useData();
  const { algorithms } = useModelLibrary();
  const resultScrollRef = useRef<HTMLDivElement>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ phase: 0, current: 0, total: 0 });
  const [result, setResult] = useState<BacktestResultV2 | null>(null);
  const [error, setError] = useState('');
  const [selectedTypeId, setSelectedTypeId] = useState<string>(
    types.find(t => t.enabled)?.id || '',
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showExpertMetrics, setShowExpertMetrics] = useState(false);
  const [preset, setPreset] = useState<PresetState>('standard');
  const [applied, setApplied] = useState(false);
  const [loadedTypeSnapshot, setLoadedTypeSnapshot] = useState<PredictionTypeConfig | null>(null);
  const [history, setHistory] = useState<V2HistoryRecord[]>(() => {
    try { return loadFromStorage<V2HistoryRecord[]>(V2_HISTORY_KEY) || []; } catch { return []; }
  });
  const [showHistory, setShowHistory] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 高级参数（跟随预设变化，可手动微调）
  const [trainSize, setTrainSize] = useState(200);
  const [validationSize, setValidationSize] = useState(30);
  const [testSize, setTestSize] = useState(30);
  const [purgeGap, setPurgeGap] = useState(5);
  const [stepSize, setStepSize] = useState(30);
  const [maxModels, setMaxModels] = useState(8);
  const [minSamplesForSelection, setMinSamplesForSelection] = useState(20);
  const [randomSeed, setRandomSeed] = useState(42);
  const [topKText, setTopKText] = useState('');

  const markCustom = () => setPreset('custom');

  // 打开面板时：根据数据量自动选择合适的预设
  useEffect(() => {
    if (open) {
      const auto = pickPreset(data.length);
      setPreset(auto);
      const p = PRESETS[auto];
      setTrainSize(p.trainSize);
      setValidationSize(p.validationSize);
      setTestSize(p.testSize);
      setPurgeGap(p.purgeGap);
      setResult(null);
      setApplied(false);
      setError('');
      setLoadedTypeSnapshot(null);
      // 确保选中一个启用的类型
      const firstEnabled = types.find(t => t.enabled);
      const stillSelected = firstEnabled && types.find(t => t.enabled && t.id === selectedTypeId);
      if (firstEnabled && !stillSelected) {
        setSelectedTypeId(firstEnabled.id);
      }
      // 其余数值参数取该类型的默认值
      const base = getDefaultBacktestConfig((stillSelected || firstEnabled)?.id || '');
      setStepSize(base.stepSize);
      setMaxModels(base.maxModels ?? 8);
      setMinSamplesForSelection(base.minSamplesForSelection);
      setRandomSeed(base.randomSeed);
      setTopKText('');
    }
  }, [open, data.length, types]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyPreset = (key: PresetKey) => {
    const p = PRESETS[key];
    setPreset(key);
    setTrainSize(p.trainSize);
    setValidationSize(p.validationSize);
    setTestSize(p.testSize);
    setPurgeGap(p.purgeGap);
  };

  const handleRun = useCallback(async () => {
    const type = types.find(t => t.id === selectedTypeId) || loadedTypeSnapshot;
    if (!type) { alert('请选择预测类型'); return; }
    const minNeed = trainSize + validationSize + testSize + purgeGap * 2;
    if (data.length < minNeed) {
      alert(`数据不足！当前 ${data.length} 期，至少需要 ${minNeed} 期。建议切换到「快速模式」或补充更多历史数据。`);
      return;
    }

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setRunning(true);
    setError('');
    setResult(null);
    setApplied(false);
    setProgress({ phase: 0, current: 0, total: 0 });

    try {
      const base = getDefaultBacktestConfig(type.id);
      const parsedTopK = topKText
        .split(/[,，\s]+/)
        .map(s => parseInt(s, 10))
        .filter(n => Number.isFinite(n) && n > 0 && n < type.categories.length)
        .filter((v, i, arr) => arr.indexOf(v) === i)
        .sort((a, b) => a - b);
      const config: BacktestConfig = {
        ...base,
        trainSize,
        validationSize,
        testSize,
        purgeGap,
        stepSize: Math.max(1, Math.floor(stepSize)),
        maxModels: Math.max(1, Math.floor(maxModels)),
        minSamplesForSelection: Math.max(1, Math.floor(minSamplesForSelection)),
        randomSeed: Math.max(0, Math.floor(randomSeed)),
        topKValues: parsedTopK.length > 0 ? parsedTopK : base.topKValues,
      };

      const res = await runWalkForwardBacktest(
        data,
        type,
        algorithms,
        config,
        {
          onProgress: (phase: number, current: number, total: number) => setProgress({ phase, current, total }),
          signal: ctrl.signal,
        },
      );

      setResult(res);
      // 保存本次回测记录，方便随时查看
      const rec: V2HistoryRecord = {
        id: `${Date.now()}_${res.typeId}`,
        createdAt: res.createdAt || new Date().toISOString(),
        typeId: res.typeId,
        typeName: type.name,
        preset,
        typeSnapshot: type,
        result: res,
      };
      setHistory(prev => {
        const next = [rec, ...prev].slice(0, MAX_V2_HISTORY);
        saveToStorage(next, V2_HISTORY_KEY);
        return next;
      });
      setTimeout(() => {
        resultScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    } catch (e: any) {
      const msg = e?.message || String(e) || '回测失败';
      if (msg.includes('取消') || msg.includes('Abort')) {
        setError('回测已取消');
      } else {
        setError(msg);
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }, [data, types, algorithms, selectedTypeId, loadedTypeSnapshot, trainSize, validationSize, testSize, purgeGap, stepSize, maxModels, minSamplesForSelection, randomSeed, topKText, preset]);

  const loadHistoryRecord = (rec: V2HistoryRecord) => {
    const c = rec.result.config;
    setSelectedTypeId(rec.typeId);
    setLoadedTypeSnapshot(rec.typeSnapshot);
    setPreset(rec.preset);
    setTrainSize(c.trainSize);
    setValidationSize(c.validationSize);
    setTestSize(c.testSize);
    setPurgeGap(c.purgeGap);
    setStepSize(c.stepSize);
    setMaxModels(c.maxModels ?? 8);
    setMinSamplesForSelection(c.minSamplesForSelection);
    setRandomSeed(c.randomSeed);
    setTopKText(c.topKValues.join(','));
    setResult(reviveResult(rec.result));
    setError('');
    setApplied(false);
    setShowHistory(false);
    setTimeout(() => {
      resultScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  };

  const deleteHistoryRecord = (id: string) => {
    setHistory(prev => {
      const next = prev.filter(r => r.id !== id);
      saveToStorage(next, V2_HISTORY_KEY);
      return next;
    });
  };

  const clearHistory = () => {
    setHistory(() => { saveToStorage([], V2_HISTORY_KEY); return []; });
  };

  const handleCancel = () => {
    if (abortRef.current && running) {
      abortRef.current.abort();
    }
  };

  const enabledTypes = types.filter(t => t.enabled);
  const selectedInEnabled = enabledTypes.some(t => t.id === selectedTypeId);
  const currentType = types.find(t => t.id === selectedTypeId) || loadedTypeSnapshot || undefined;

  /** 计算"推荐 TopN" 的展示数组（根据类型分类数自适应）——确保6、9等常用数量都有 */
  const computeTopKList = (type: PredictionTypeConfig): { k: number; label: string }[] => {
    const total = type.categories.length;
    const anchor = type.resultCount || Math.ceil(total * 0.5);
    const ks = new Set<number>();
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7].forEach(r => ks.add(Math.max(1, Math.round(total * r))));
    ks.add(anchor);
    [3, 4, 5, 6, 7, 8, 9, 10].forEach(n => n < total && ks.add(n));
    if (type.id === 'number') { [10, 12, 15, 18, 20, 22, 25, 30, 35, 40].forEach(n => n < total && ks.add(n)); }
    if (type.id === 'tail') { [2, 3, 5, 6, 7, 8, 9].forEach(n => n < total && ks.add(n)); }
    if (type.id === 'zodiac') { [3, 4, 5, 6, 7, 8, 9, 10].forEach(n => n < total && ks.add(n)); }
    const arr = Array.from(ks).filter(k => k > 0 && k < total).sort((a, b) => a - b);
    return arr.map(k => ({ k, label: `Top${k}` }));
  };

  /** 从 hitRateByK 安全取值——目标 K 不存在时，用最接近的已计算 K 近似显示，避免 6/9 等显示为 0% */
  const safeHitRate = (targetK: number, hitMap: Record<string | number, number> | undefined): { rate: number; actualK: number; approx: boolean } => {
    const map: Record<number, number> = {};
    Object.entries(hitMap || {}).forEach(([k, v]) => {
      const key = typeof k === 'string' ? parseInt(k, 10) : k;
      if (!Number.isNaN(key)) map[key] = v;
    });
    const available = Object.keys(map).map(Number).sort((a, b) => a - b);
    if (available.length === 0) return { rate: 0, actualK: targetK, approx: true };
    if (map[targetK] !== undefined) return { rate: map[targetK], actualK: targetK, approx: false };
    let best = available[0];
    let bestDist = Math.abs(targetK - best);
    for (const k of available) {
      const d = Math.abs(targetK - k);
      if (d < bestDist) { bestDist = d; best = k; }
    }
    return { rate: map[best] ?? 0, actualK: best, approx: best !== targetK };
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-6 pb-10 bg-black/50" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl mx-4 max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-gray-100 sticky top-0 bg-white z-10 rounded-t-2xl">
          <div>
            <h3 className="font-bold text-gray-800 flex items-center gap-2 text-lg">
              <BarChart3 className="w-5 h-5 text-indigo-500" />
              回测验证 · 看看你的算法组合历史表现如何
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Walk-Forward 滚动验证 · 多算法选优 + 防过拟合 · 重点看「大范围命中率」
            </p>
          </div>
          <button onClick={onClose} className="p-2 text-gray-400 hover:bg-gray-100 rounded-xl transition">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* ========================================= */}
          {/*  一、快速配置区                            */}
          {/* ========================================= */}
          <div className="space-y-4">
            {/* 类型选择 + 数据提醒 */}
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[200px]">
                <label className="text-xs text-gray-500 font-medium block mb-1">回测哪个预测类型？</label>
                <select
                  value={selectedTypeId}
                  onChange={e => { setSelectedTypeId(e.target.value); setLoadedTypeSnapshot(null); setResult(null); setApplied(false); }}
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400"
                >
                  {!selectedInEnabled && currentType && (
                    <option value={selectedTypeId}>
                      {currentType.name}（{loadedTypeSnapshot ? '历史类型' : '已停用'}）
                    </option>
                  )}
                  {enabledTypes.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.name}（推荐{t.resultCount}个 · 共{t.categories.length}分类）
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-xs text-gray-400 px-3 py-2 bg-gray-50 rounded-xl">
                📊 当前数据：<span className="font-semibold text-gray-600">{data.length}</span> 期
              </div>
            </div>

            {/* 三档预设 */}
            <div>
              <label className="text-xs text-gray-500 font-medium block mb-2">选择回测强度</label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(Object.keys(PRESETS) as PresetKey[]).map(key => {
                  const p = PRESETS[key];
                  const enough = data.length >= p.minData;
                  const active = preset === key;
                  return (
                    <button
                      key={key}
                      onClick={() => enough && applyPreset(key)}
                      disabled={!enough || running}
                      className={`text-left p-3 rounded-xl border-2 transition-all ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 shadow-sm'
                          : enough
                            ? 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'
                            : 'border-gray-100 bg-gray-50 opacity-50 cursor-not-allowed'
                      } ${running ? 'pointer-events-none' : ''}`}
                    >
                      <div className="flex items-center gap-2 text-sm font-semibold mb-1" style={{ color: active ? '#4f46e5' : '#374151' }}>
                        {p.icon}
                        {p.label}
                        {!enough && <span className="text-[10px] text-red-500 font-normal">数据不足</span>}
                      </div>
                      <div className="text-[11px] text-gray-500 leading-relaxed">{p.desc}</div>
                      <div className="text-[10px] text-gray-400 mt-1">
                        需{p.minData}+期 · 训练{p.trainSize} / 验证{p.validationSize} / 测试{p.testSize}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 高级参数（折叠） */}
            <div className="border border-gray-100 rounded-xl overflow-hidden">
              <button
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-gray-500 hover:bg-gray-50 transition"
              >
                <span>高级参数（训练/验证/测试窗口）</span>
                {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showAdvanced && (
                <div className="px-4 pb-4 pt-1 border-t border-gray-50">
                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">训练窗口</label>
                      <input type="number" min={30} max={800} value={trainSize}
                        onChange={e => { setTrainSize(Math.max(30, parseInt(e.target.value) || 200)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">验证窗口</label>
                      <input type="number" min={5} max={200} value={validationSize}
                        onChange={e => { setValidationSize(Math.max(5, parseInt(e.target.value) || 30)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">测试窗口</label>
                      <input type="number" min={5} max={200} value={testSize}
                        onChange={e => { setTestSize(Math.max(5, parseInt(e.target.value) || 30)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">Purge间隔</label>
                      <input type="number" min={0} max={30} value={purgeGap}
                        onChange={e => { setPurgeGap(Math.max(0, parseInt(e.target.value) || 5)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">窗口步长</label>
                      <input type="number" min={1} max={500} value={stepSize}
                        onChange={e => { setStepSize(Math.max(1, parseInt(e.target.value) || 30)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">最大模型数</label>
                      <input type="number" min={1} max={14} value={maxModels}
                        onChange={e => { setMaxModels(Math.max(1, parseInt(e.target.value) || 8)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">最小样本</label>
                      <input type="number" min={1} max={500} value={minSamplesForSelection}
                        onChange={e => { setMinSamplesForSelection(Math.max(1, parseInt(e.target.value) || 20)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-400 block mb-1">随机种子</label>
                      <input type="number" min={0} value={randomSeed}
                        onChange={e => { setRandomSeed(Math.max(0, parseInt(e.target.value) || 0)); markCustom(); }}
                        className="w-20 px-2 py-1.5 border border-gray-200 rounded-lg text-sm text-center" />
                    </div>
                  </div>
                  <div className="mt-2">
                    <label className="text-[11px] text-gray-400 block mb-1">TopN 评估列表（逗号分隔，留空=按类型自动）</label>
                    <input type="text" value={topKText}
                      onChange={e => { setTopKText(e.target.value); markCustom(); }}
                      placeholder="如 1,3,5,10,20"
                      className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm" />
                  </div>
                  <div className="text-[11px] text-gray-400 mt-2">
                    合计需 {trainSize + validationSize + testSize + purgeGap * 2}+ 期数据 · 步长控制滚动窗口间隔
                  </div>
                </div>
              )}
            </div>

            {/* 开始按钮 */}
            <div className="flex items-center gap-3">
              <button
                onClick={handleRun}
                disabled={running}
                className="flex-1 px-6 py-3 bg-gradient-to-r from-indigo-600 to-purple-600 text-white rounded-xl text-sm font-semibold hover:from-indigo-700 hover:to-purple-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-indigo-500/20 flex items-center justify-center gap-2"
              >
                {running ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                    回测中，请稍候...
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    开始回测 · {preset === 'custom' ? '自定义参数' : PRESETS[preset].label}
                  </>
                )}
              </button>
            </div>

            {/* 历史回测记录 */}
            <div className="border border-gray-100 rounded-xl overflow-hidden">
              <button
                onClick={() => setShowHistory(v => !v)}
                className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-gray-500 hover:bg-gray-50 transition"
              >
                <span className="flex items-center gap-1.5">
                  <History className="w-4 h-4" />
                  历史回测记录（{history.length}）
                  <span className="text-gray-400 font-normal">最多保留 {MAX_V2_HISTORY} 条</span>
                </span>
                {showHistory ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showHistory && (
                <div className="px-4 pb-4 pt-1 border-t border-gray-50">
                  {history.length === 0 ? (
                    <div className="py-5 text-center text-xs text-gray-400">暂无回测记录</div>
                  ) : (
                    <>
                      <div className="flex justify-end mb-2">
                        <button onClick={clearHistory} className="text-xs text-red-500 hover:text-red-700 px-2 py-1 border border-red-200 rounded-lg hover:bg-red-50">清空全部</button>
                      </div>
                      <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                        {history.map(rec => {
                          const risk = rec.result.overfit.riskLevel;
                          const riskText = risk === 'low' ? '低' : risk === 'medium' ? '中' : '高';
                          const riskCls = risk === 'low' ? 'bg-emerald-50 text-emerald-600' : risk === 'medium' ? 'bg-amber-50 text-amber-600' : 'bg-rose-50 text-rose-600';
                          return (
                            <div key={rec.id} className="border border-gray-100 rounded-xl p-3 hover:bg-gray-50/60 transition">
                              <div className="flex items-center justify-between flex-wrap gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                  <span className="font-medium text-gray-800">{rec.typeName}</span>
                                  <span className="bg-indigo-50 text-indigo-600 px-1.5 py-0.5 rounded-lg">
                                    Top1 {(rec.result.metrics.hitRate * 100).toFixed(1)}%
                                  </span>
                                  <span className="bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded-lg">{rec.result.totalWindows} 窗口</span>
                                  <span className={`px-1.5 py-0.5 rounded-lg ${riskCls}`}>过拟合 {riskText}</span>
                                  <span className="text-gray-400">
                                    训练{rec.result.config.trainSize}/验证{rec.result.config.validationSize}/测试{rec.result.config.testSize}
                                  </span>
                                  <span className="text-gray-300">{new Date(rec.createdAt).toLocaleString()}</span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button onClick={() => loadHistoryRecord(rec)}
                                    className="px-2 py-1 bg-indigo-600 text-white rounded-lg text-xs hover:bg-indigo-700 flex items-center gap-1">
                                    <Eye className="w-3.5 h-3.5" /> 查看结果
                                  </button>
                                  <button onClick={() => deleteHistoryRecord(rec.id)}
                                    className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg">
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ========================================= */}
          {/*  二、进度条                                */}
          {/* ========================================= */}
          {/* 进度条 + 取消按钮 */}
          {running && (
            <div className="py-4 px-5 bg-indigo-50/60 border border-indigo-100 rounded-xl">
              <div className="text-sm text-gray-700 mb-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-500" />
                  {progress.phase === 0 && '数据校验与初始化...'}
                  {progress.phase === 1 && `窗口训练中 ${progress.current + 1}/${progress.total} · 计算各算法表现`}
                  {progress.phase === 2 && `子集搜索 ${progress.current + 1}/${progress.total} · 找最优算法组合`}
                  {progress.phase === 3 && `权重优化 ${progress.current + 1}/${progress.total} · 精确调整权重`}
                  {progress.phase === 4 && '汇总所有窗口结果，生成最终报告...'}
                </div>
                <button
                  onClick={handleCancel}
                  className="flex items-center gap-1 px-3 py-1 text-xs text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg transition"
                >
                  <XCircle className="w-3.5 h-3.5" /> 取消回测
                </button>
              </div>
              {progress.total > 0 && (
                <div className="w-full h-2 bg-white rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 rounded-full transition-all duration-200"
                    style={{ width: `${Math.min(100, ((progress.phase - 1 + (progress.current / Math.max(1, progress.total))) / 4) * 100)}%` }}
                  />
                </div>
              )}
              <div className="text-xs text-gray-400 mt-1.5">
                提示：算法多时可能比较慢，不想等可以点右上角取消
              </div>
            </div>
          )}

          {/* ========================================= */}
          {/*  三、错误提示                              */}
          {/* ========================================= */}
          {error && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-600 flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">回测出错了</div>
                <div className="mt-0.5 text-red-500">{error}</div>
              </div>
            </div>
          )}

          {/* ========================================= */}
          {/*  四、结果展示（核心）                      */}
          {/* ========================================= */}
          {result && currentType && (
            <div ref={resultScrollRef} className="space-y-5 scroll-mt-24">
              {/* 4.1 核心结论大卡片 */}
              <div className="relative overflow-hidden rounded-2xl p-6 bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-white shadow-xl">
                <div className="absolute -right-10 -top-10 w-40 h-40 bg-white/10 rounded-full blur-2xl" />
                <div className="absolute -left-6 -bottom-14 w-40 h-40 bg-white/10 rounded-full blur-2xl" />
                <div className="relative">
                  <div className="text-xs text-white/70 uppercase tracking-wider font-medium mb-1">
                    {currentType.name} · {result.totalWindows} 个滚动窗口验证
                  </div>
                  <div className="text-2xl font-bold mb-4 flex items-center gap-2">
                    <Target className="w-7 h-7" />
                    核心结论
                  </div>

                  {/* 关键 TopN 命中率对比 */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                    {computeTopKList(currentType).slice(0, 4).map(({ k }) => {
                      const { rate: hit, actualK, approx } = safeHitRate(k, result.metrics.hitRateByK);
                      const rand = randomHitRate(k, currentType.categories.length);
                      const uplift = hit - rand;
                      const color =
                        uplift > 0.05 ? 'bg-emerald-400/30 border-emerald-300/50' :
                        uplift > 0 ? 'bg-lime-400/20 border-lime-300/40' :
                        'bg-white/10 border-white/20';
                      return (
                        <div key={k} className={`rounded-xl p-3 border backdrop-blur-sm ${color}`}>
                          <div className="text-[11px] text-white/70 mb-0.5">
                            推荐 {k} 个{approx && actualK !== k ? (
                              <span className="ml-1 opacity-70">≈{actualK}</span>
                            ) : null}
                          </div>
                          <div className="text-2xl font-extrabold tracking-tight">
                            {(hit * 100).toFixed(0)}
                            <span className="text-sm font-semibold text-white/70">%</span>
                          </div>
                          <div className="text-[11px] mt-0.5">
                            {uplift >= 0 ? (
                              <span className="text-emerald-200">
                                比随机 +{(uplift * 100).toFixed(1)}%
                              </span>
                            ) : (
                              <span className="text-pink-200">
                                比随机 {(uplift * 100).toFixed(1)}%
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 过拟合一句话结论 */}
                  <div className="flex items-center gap-2 text-sm bg-white/10 rounded-xl px-3 py-2 backdrop-blur-sm">
                    {result.overfit.riskLevel === 'low' && <span className="text-xl">😃</span>}
                    {result.overfit.riskLevel === 'medium' && <span className="text-xl">😐</span>}
                    {result.overfit.riskLevel === 'high' && <span className="text-xl">😰</span>}
                    <span className="font-medium">
                      过拟合风险：{result.overfit.riskLevel === 'low' ? '低 · 结果比较可信，可以直接用' :
                        result.overfit.riskLevel === 'medium' ? '中 · 可用但建议观察几期再重仓' :
                          '高 · 历史好但可能是运气，建议换参数或加数据再跑'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 4.2 详细 TopN 命中率对比表（含随机对比） */}
              <div className="border border-gray-100 rounded-2xl p-5">
                <h4 className="text-sm font-bold text-gray-800 mb-3 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-indigo-500" />
                  「推荐 N 个」命中率全对比
                  <span className="text-xs font-normal text-gray-400">（和纯瞎猜对比，看算法有没有真本事）</span>
                </h4>
                {(() => {
                  const oosTotal = (result.oosSamples != null && result.oosSamples > 0)
                    ? result.oosSamples
                    : result.walkForwardResults.reduce(
                      (s, r) => s + Math.max(0, (r.testRange?.end ?? 0) - (r.testRange?.start ?? 0) + 1), 0);
                  return (
                    <div className="text-[11px] text-gray-400 mb-2">
                      置信区间为 95% Wilson（合并全部 OOS 测试样本）· 样本量 {oosTotal} 期
                    </div>
                  );
                })()}
                <div className="space-y-2.5">
                  {computeTopKList(currentType).map(({ k }) => {
                    const { rate: hit, actualK, approx } = safeHitRate(k, result.metrics.hitRateByK);
                    const rand = randomHitRate(k, currentType.categories.length);
                    const pct = (v: number) => (v * 100).toFixed(1);
                    const diff = hit - rand;
                    const hits = result.oosHitsByK?.[k];
                    const oosTotal = (result.oosSamples != null && result.oosSamples > 0)
                      ? result.oosSamples
                      : result.walkForwardResults.reduce(
                        (s, r) => s + Math.max(0, (r.testRange?.end ?? 0) - (r.testRange?.start ?? 0) + 1), 0);
                    const ci = hits != null && oosTotal > 0 ? wilsonInterval(hits, oosTotal) : null;
                    return (
                      <div key={k}>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-medium text-gray-600">
                            推荐 {k} 个 / {currentType.categories.length}
                            {approx && actualK !== k ? (
                              <span className="text-amber-500 ml-1">
                                （按≈Top{actualK}）
                              </span>
                            ) : null}
                            <span className="text-gray-400 font-normal ml-1">
                              （随机概率 {pct(rand)}%）
                            </span>
                          </span>
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-gray-500">
                              算法 {pct(hit)}%
                            </span>
                            {ci && hits != null ? (
                              <span className="font-mono text-gray-400" title={`命中 ${hits} 次 / OOS 样本 ${oosTotal} 期`}>
                                {formatConfidenceInterval(ci)}
                              </span>
                            ) : null}
                            <span className={`font-semibold ${diff >= 0 ? 'text-emerald-600' : 'text-rose-500'}`}>
                              {diff >= 0 ? '▲' : '▼'} {Math.abs(diff * 100).toFixed(1)}%
                            </span>
                          </div>
                        </div>
                        <div className="relative w-full h-6 bg-gray-100 rounded-full overflow-hidden">
                          {/* 随机概率基线 */}
                          <div
                            className="absolute inset-y-0 left-0 bg-gray-300/60"
                            style={{ width: `${Math.min(100, rand * 100)}%` }}
                          />
                          {/* 实际命中率 */}
                          <div
                            className={`absolute inset-y-0 left-0 rounded-full ${
                              diff >= 0
                                ? 'bg-gradient-to-r from-emerald-400 to-green-500'
                                : 'bg-gradient-to-r from-amber-400 to-orange-500'
                            }`}
                            style={{ width: `${Math.min(100, hit * 100)}%` }}
                          />
                          {/* 分界线 */}
                          <div
                            className="absolute inset-y-0 w-0.5 bg-gray-500/60"
                            style={{ left: `${Math.min(100, rand * 100)}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-[10px] text-gray-400 mt-0.5">
                          <span>← 灰色条 = 瞎猜的命中概率</span>
                          <span>彩色超出灰色 = 算法带来的提升 →</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 4.3 最优算法组合 + 一键应用 */}
              <div className="border border-gray-100 rounded-2xl p-5">
                <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                  <h4 className="text-sm font-bold text-gray-800 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-500" />
                    回测选出的最优算法组合
                    <span className="text-xs font-normal text-gray-400">
                      （{result.selectedModels.length} 个算法 · 自动去相关 + 稀疏化）
                    </span>
                  </h4>
                  {onApplyWeights && (
                    <button
                      onClick={() => {
                        const w = result.selectedModels
                          .filter(m => m.weight > 0.001)
                          .map(m => ({ id: m.modelId, weight: m.weight }));
                        onApplyWeights(selectedTypeId, w);
                        setApplied(true);
                      }}
                      disabled={applied}
                      className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all ${
                        applied
                          ? 'bg-emerald-50 text-emerald-600 border border-emerald-200 cursor-default'
                          : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-md shadow-indigo-500/20'
                      }`}
                    >
                      {applied ? (
                        <><Check className="w-3.5 h-3.5" /> 已应用到当前类型</>
                      ) : (
                        <><ArrowRight className="w-3.5 h-3.5" /> 一键应用到「{currentType.name}」</>
                      )}
                    </button>
                  )}
                </div>

                {/* 算法权重条 */}
                <div className="space-y-2">
                  {result.selectedModels.map(m => {
                    const w = m.weight;
                    return (
                      <div key={m.modelId} className="flex items-center gap-3">
                        <div className="w-24 text-xs font-medium text-gray-700 flex-shrink-0">
                          {ALGO_NAMES[m.modelId] || m.modelId}
                        </div>
                        <div className="flex-1 h-5 bg-gray-100 rounded-lg overflow-hidden relative">
                          <div
                            className="h-full bg-gradient-to-r from-indigo-400 to-purple-500 rounded-lg transition-all"
                            style={{ width: `${Math.min(100, w * 100 * 1.5)}%` }}
                          />
                          <div className="absolute inset-0 flex items-center px-2">
                            <span className="text-[10px] font-mono font-semibold text-white drop-shadow-sm">
                              {(w * 100).toFixed(0)}%
                            </span>
                          </div>
                        </div>
                        <div className="w-20 text-right text-[11px] text-gray-400">
                          稳定性 {(m.stability || 0).toFixed(2)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {result.selectedModels.length === 0 && (
                  <div className="text-xs text-gray-400 italic">未选出算法（可能数据不足）</div>
                )}
              </div>

              {/* 4.4 与 Baseline 对比（谁打得过谁） */}
              {result.baselineResults.length > 0 && (
                <div className="border border-gray-100 rounded-2xl p-5">
                  <h4 className="text-sm font-bold text-gray-800 mb-3 flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-sky-500" />
                    和「懒人策略」对比
                    <span className="text-xs font-normal text-gray-400">
                      （你的算法模型要赢这些才算真的有用）
                    </span>
                  </h4>
                  <div className="space-y-3">
                    {/* 你的算法 */}
                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-semibold text-indigo-700">🌟 你的算法组合（回测最优）</span>
                        <span className="font-mono font-bold text-indigo-600">
                          {(result.metrics.hitRate * 100).toFixed(1)}% Top1
                        </span>
                      </div>
                      <div className="w-full h-7 bg-indigo-50 rounded-lg overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-indigo-500 to-purple-500 rounded-lg relative"
                          style={{ width: `${Math.min(100, result.metrics.hitRate * 300)}%` }}
                        />
                      </div>
                    </div>
                    {/* 各 baseline */}
                    {result.baselineResults.map(b => {
                      const beat = result.metrics.hitRate > b.metrics.hitRate;
                      return (
                        <div key={b.baselineType}>
                          <div className="flex items-center justify-between text-xs mb-1">
                            <span className="text-gray-500">
                              {BASELINE_LABELS[b.baselineType] || b.baselineType}
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-gray-500">
                                {(b.metrics.hitRate * 100).toFixed(1)}%
                              </span>
                              {beat ? (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 font-semibold">
                                  打赢 ✓
                                </span>
                              ) : (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-500 font-semibold">
                                  没打赢
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="w-full h-6 bg-gray-100 rounded-lg overflow-hidden">
                            <div
                              className={`h-full rounded-lg ${beat ? 'bg-gray-300' : 'bg-amber-400'}`}
                              style={{ width: `${Math.min(100, b.metrics.hitRate * 300)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 4.5 稳定性指标（人话版） */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-gradient-to-br from-sky-50 to-blue-50 rounded-2xl p-4 border border-sky-100">
                  <div className="text-xs text-sky-600 font-medium mb-1">滚动窗口</div>
                  <div className="text-2xl font-extrabold text-sky-700">{result.totalWindows}</div>
                  <div className="text-[11px] text-sky-500/80 mt-0.5">独立验证次数</div>
                </div>
                <div className="bg-gradient-to-br from-amber-50 to-orange-50 rounded-2xl p-4 border border-amber-100">
                  <div className="text-xs text-amber-600 font-medium mb-1">稳定性评分</div>
                  <div className="text-2xl font-extrabold text-amber-700">
                    {(result.stability.stabilityScore * 100).toFixed(0)}
                    <span className="text-sm">/100</span>
                  </div>
                  <div className="text-[11px] text-amber-500/80 mt-0.5">
                    {result.stability.stabilityScore > 0.8 ? '很稳，各期表现一致 ✓' :
                      result.stability.stabilityScore > 0.6 ? '还可以，偶有波动' : '波动较大，时好时坏'}
                  </div>
                </div>
                <div className="bg-gradient-to-br from-violet-50 to-purple-50 rounded-2xl p-4 border border-violet-100">
                  <div className="text-xs text-violet-600 font-medium mb-1">平均倒数排名</div>
                  <div className="text-2xl font-extrabold text-violet-700">
                    {(result.metrics.mrr * 100).toFixed(0)}
                    <span className="text-sm">%</span>
                  </div>
                  <div className="text-[11px] text-violet-500/80 mt-0.5">
                    排名越靠前分越高（≥30%算不错）
                  </div>
                </div>
                <div className="bg-gradient-to-br from-emerald-50 to-green-50 rounded-2xl p-4 border border-emerald-100">
                  <div className="text-xs text-emerald-600 font-medium mb-1">过拟合程度</div>
                  <div className={`text-2xl font-extrabold ${
                    result.overfit.riskLevel === 'low' ? 'text-emerald-600' :
                    result.overfit.riskLevel === 'medium' ? 'text-amber-600' : 'text-rose-600'
                  }`}>
                    {result.overfit.riskLevel === 'low' ? '低' :
                      result.overfit.riskLevel === 'medium' ? '中' : '高'}
                  </div>
                  <div className="text-[11px] text-emerald-500/80 mt-0.5">
                    IS/OOS 差距 {(result.overfit.isToOosGap * 100).toFixed(1)}%
                  </div>
                </div>
              </div>

              {/* 4.6 专业指标（折叠，给想深入看的人） */}
              <div className="border border-gray-100 rounded-2xl overflow-hidden">
                <button
                  onClick={() => setShowExpertMetrics(!showExpertMetrics)}
                  className="w-full flex items-center justify-between px-5 py-3 text-xs text-gray-500 hover:bg-gray-50 transition"
                >
                  <span className="font-medium">🔬 专业指标面板（MRR / LogLoss / Brier / 窗口明细）</span>
                  {showExpertMetrics ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
                {showExpertMetrics && (
                  <div className="px-5 pb-5 pt-2 space-y-4 border-t border-gray-50 text-xs">
                    {/* 指标数据 */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="p-3 bg-gray-50 rounded-xl">
                        <div className="text-gray-400 mb-1">Top1 命中率</div>
                        <div className="font-mono font-bold text-gray-700">{(result.metrics.hitRate * 100).toFixed(2)}%</div>
                      </div>
                      <div className="p-3 bg-gray-50 rounded-xl">
                        <div className="text-gray-400 mb-1">MRR</div>
                        <div className="font-mono font-bold text-gray-700">{result.metrics.mrr.toFixed(4)}</div>
                      </div>
                      <div className="p-3 bg-gray-50 rounded-xl">
                        <div className="text-gray-400 mb-1">LogLoss</div>
                        <div className="font-mono font-bold text-gray-700">{result.metrics.logLoss.toFixed(4)}</div>
                      </div>
                      <div className="p-3 bg-gray-50 rounded-xl">
                        <div className="text-gray-400 mb-1">Brier</div>
                        <div className="font-mono font-bold text-gray-700">{result.metrics.brierScore.toFixed(4)}</div>
                      </div>
                    </div>
                    {/* 窗口明细 */}
                    {result.walkForwardResults.length > 0 && (
                      <div>
                        <div className="font-medium text-gray-700 mb-2">
                          各窗口明细（共 {result.walkForwardResults.length} 个）
                        </div>
                        <div className="max-h-60 overflow-y-auto space-y-1.5 pr-2">
                          {result.walkForwardResults.map(w => {
                            const v = w.validationMetrics.compositeScore;
                            const t = w.testMetrics.compositeScore;
                            const diff = t - v;
                            return (
                              <div key={w.windowId} className="flex items-center gap-2 p-2 bg-gray-50 rounded-lg">
                                <span className="font-mono text-[11px] text-gray-500 w-20 flex-shrink-0">
                                  {w.windowId}
                                </span>
                                <div className="flex-1 flex items-center gap-3 text-[11px]">
                                  <span className="text-gray-500">
                                    模型: <span className="text-gray-700">{w.selectedModels.length}个</span>
                                  </span>
                                  <span className="text-gray-500">
                                    验证: <span className="font-mono text-indigo-600">{(v * 100).toFixed(1)}</span>
                                  </span>
                                  <span className="text-gray-500">
                                    OOS: <span className={`font-mono ${t >= v ? 'text-emerald-600' : 'text-rose-500'}`}>
                                      {(t * 100).toFixed(1)}
                                    </span>
                                  </span>
                                  <span className={`ml-auto font-semibold ${diff >= -0.05 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                    {diff >= -0.05 ? '✓' : '⚠'} {(diff * 100).toFixed(1)}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

            </div>
          )}

          {/* ========================================= */}
          {/*  空状态（还没跑过）                        */}
          {/* ========================================= */}
          {!running && !result && !error && (
            <div className="py-10 px-6 text-center border-2 border-dashed border-gray-200 rounded-2xl">
              <div className="text-5xl mb-3">🎯</div>
              <div className="text-sm font-semibold text-gray-700 mb-1">
                选一个模式，点「开始回测」就行
              </div>
              <div className="text-xs text-gray-400 max-w-sm mx-auto leading-relaxed">
                回测会把历史数据分成一段一段，模拟真实情况：<br/>
                用"过去"训练算法 → 用"当时的未来"检验准不准<br/>
                这样才能知道你现在这套算法，真的遇到未来时会不会管用。
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
