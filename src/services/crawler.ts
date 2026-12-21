import { getZodiacByNumber } from '../utils/lunarCalendar';

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:89.0) Gecko/20100101 Firefox/89.0',
];

interface RetryConfig {
  total: number;
  read: number;
  connect: number;
  backoffFactor: number;
  statusForcelist: number[];
}

export interface LotteryRecord {
  Date: string;
  Year: number;
  Issue: string;
  Num1: number;
  Num2: number;
  Num3: number;
  Num4: number;
  Num5: number;
  Num6: number;
  Special: number;
  Special_Zodiac: string;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const getRandomUserAgent = () => {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
};

async function fetchWithRetry(url: string, maxRetries = 3, backoffFactor = 0.5): Promise<Response | null> {
  const retryConfig: RetryConfig = {
    total: maxRetries,
    read: maxRetries,
    connect: maxRetries,
    backoffFactor,
    statusForcelist: [500, 502, 503, 504],
  };

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent': getRandomUserAgent(),
        },
        signal: AbortSignal.timeout(15000),
      });

      if (response.ok) {
        return response;
      } else if (retryConfig.statusForcelist.includes(response.status)) {
        const waitTime = backoffFactor * Math.pow(2, attempt) * 1000;
        await sleep(waitTime);
        continue;
      } else {
        return null;
      }
    } catch {
      if (attempt === maxRetries - 1) {
        return null;
      }
      const waitTime = backoffFactor * Math.pow(2, attempt) * 1000;
      await sleep(waitTime);
    }
  }

  return null;
}

const DATA_SOURCES = [
  {
    name: '123720彩票网',
    baseUrl: 'https://kj.123720c.com/kj/',
    yearUrls: (year: number) => [
      `${year}/`,
      `?year=${year}`,
      `index_${year}.html`,
      `history/${year}.html`,
      `${year}.html`,
    ],
    validation: (text: string) => /ball/i.test(text) && text.includes('六合彩'),
  },
  {
    name: '澳门六合彩',
    baseUrl: 'https://38.11.29.1:50001/historys/mo/',
    yearUrls: (year: number) => [
      `${year}.html`,
    ],
    validation: (text: string) => text.length > 1000,
  },
  {
    name: '开奖1868-API',
    type: 'api' as const,
    apiUrl: 'https://www.kj1868.cc/openapi/drawLottery/nam6/last.kj',
    pageSize: 100,
  },
];

async function fetchFromApi(source: typeof DATA_SOURCES[0], year: number): Promise<LotteryRecord[] | null> {
  if (source.type !== 'api' || !source.apiUrl) return null;

  const records: LotteryRecord[] = [];
  let page = 1;
  const maxPages = 20;

  while (page <= maxPages) {
    const url = `${source.apiUrl}?page=${page}&pageSize=${source.pageSize}`;
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': getRandomUserAgent() },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) break;

      const json = await response.json();
      if (json.status !== '10' || !json.data?.data?.length) break;

      const yearStr = String(year);
      for (const item of json.data.data) {
        const issue = item.period || '';
        if (!issue.startsWith(yearStr)) continue;

        const dateStr = item.lottery_date || '';
        const nums = (item.numbers || '').split(',').map((n: string) => parseInt(n.trim())).filter((n: number) => n >= 1 && n <= 49);
        if (nums.length < 7) continue;

        const y = parseInt(dateStr.substring(0, 4));
        const m = parseInt(dateStr.substring(5, 7));
        const d = parseInt(dateStr.substring(8, 10));

        records.push({
          Date: dateStr,
          Year: y,
          Issue: issue.substring(issue.length - 3),
          Num1: nums[0], Num2: nums[1], Num3: nums[2],
          Num4: nums[3], Num5: nums[4], Num6: nums[5],
          Special: nums[6],
          Special_Zodiac: getZodiacForCrawler(new Date(y, m - 1, d), nums[6]),
        });
      }

      if (json.data.data.length < source.pageSize) break;
      page++;
    } catch {
      break;
    }
  }

  return records.length > 0 ? records : null;
}

async function fetchHtmlFromSource(
  source: typeof DATA_SOURCES[number],
  year: number,
): Promise<string | null> {
  if (source.type === 'api' || !('baseUrl' in source)) return null;
  const urls = source.yearUrls(year).map(u => source.baseUrl + u);
  for (const url of urls) {
    const response = await fetchWithRetry(url);
    if (response) {
      const text = await response.text();
      if (source.validation(text)) return text;
    }
    await sleep(1000);
  }
  return null;
}

function recordKey(r: LotteryRecord): string {
  return `${r.Date}|${r.Issue}|${r.Special}`;
}

function mergeRecords(base: LotteryRecord[], extra: LotteryRecord[]): LotteryRecord[] {
  const seen = new Set(base.map(recordKey));
  const merged = [...base];
  for (const r of extra) {
    const k = recordKey(r);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(r);
    }
  }
  return merged;
}

/** 该年数据：先旧 HTML 源（全部尝试并合并），再用 kj1868 API 补充缺失记录 */
export async function fetchYearRecords(year: number): Promise<LotteryRecord[]> {
  let htmlRecords: LotteryRecord[] = [];

  for (const source of DATA_SOURCES) {
    if (source.type === 'api') continue;
    const html = await fetchHtmlFromSource(source, year);
    if (html) {
      const extracted = extractDataFromYear(html, year);
      if (extracted && extracted.length > 0) {
        htmlRecords = mergeRecords(htmlRecords, extracted);
      }
    }
  }

  const apiSource = DATA_SOURCES.find(s => s.type === 'api');
  let apiRecords: LotteryRecord[] = [];
  if (apiSource && apiSource.type === 'api') {
    apiRecords = (await fetchFromApi(apiSource, year)) || [];
  }

  return mergeRecords(htmlRecords, apiRecords);
}

export function extractDataFromYear(html: string, year: number): LotteryRecord[] | null {
  if (!html) return null;

  // API 数据源返回 JSON 格式
  if (html.startsWith('[')) {
    try {
      const records = JSON.parse(html) as LotteryRecord[];
      return records.length > 0 ? records : null;
    } catch {
      return null;
    }
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // 方案1：块结构解析（同时兼容 123720c 和 澳门六合彩）
  const blocks = html.match(/<div class="kj-tit">[\s\S]*?<\/div>[\s\S]*?<div class="kj-box">[\s\S]*?<\/div>/g);
  if (blocks && blocks.length > 0) {
    const draws: LotteryRecord[] = [];
    for (const block of blocks) {
      const dateMatch = block.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
      const issueMatch = block.match(/第[\s\S]*?<[^>]+>(\d+)<\/[^>]+>[\s\S]*?期/);
      if (!dateMatch || !issueMatch) continue;

      const y = parseInt(dateMatch[1]);
      const m = parseInt(dateMatch[2]);
      const d = parseInt(dateMatch[3]);
      const issueNum = issueMatch[1].padStart(3, '0');
      if (y !== year) continue;

      const balls = block.match(/<dt[^>]*class="ball-[^"]*"[^>]*>(\d+)<\/dt>/g);
      if (!balls || balls.length < 7) continue;

      const nums = balls.map(b => parseInt(b.match(/>(\d+)<\/dt>/)![1]));
      if (nums.length >= 7) {
        draws.push({
          Date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
          Year: y,
          Issue: issueNum,
          Num1: nums[0], Num2: nums[1], Num3: nums[2],
          Num4: nums[3], Num5: nums[4], Num6: nums[5],
          Special: nums[6],
          Special_Zodiac: getZodiacForCrawler(new Date(y, m - 1, d), nums[6]),
        });
      }
    }
    if (draws.length > 0) return draws.sort((a, b) => a.Date.localeCompare(b.Date));
  }

  // 方案2：全局 ball 元素扫描（旧站兜底）
  const ballElements = doc.querySelectorAll('[class*="ball"], .number, .lottery-number');
  const numbers: number[] = [];
  ballElements.forEach(elem => {
    const text = elem.textContent?.trim();
    if (text && /^\d+$/.test(text)) {
      const num = parseInt(text);
      if (num >= 1 && num <= 49) numbers.push(num);
    }
  });

  // 尝试多种日期/期号格式
  const datePatterns = [
    /六合彩开奖记录.*?(\d{4})年(\d{1,2})月(\d{1,2})日.*?第(\d+)期/,
    /第\d+期.*?(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /(\d{4})-(\d{1,2})-(\d{1,2}).*?第(\d+)期/,
    /(\d{4})\/(\d{1,2})\/(\d{1,2}).*?(\d+)[期期/]/,
  ];
  const dates: string[] = [];
  const issues: string[] = [];

  const allElements = doc.querySelectorAll('*');
  allElements.forEach(elem => {
    const text = elem.textContent || '';
    for (const dp of datePatterns) {
      const match = dp.exec(text);
      if (match) {
        const [_, y, m, d, issue] = match;
        if (parseInt(y) === year) {
          dates.push(`${y}-${String(parseInt(m)).padStart(2, '0')}-${String(parseInt(d)).padStart(2, '0')}`);
          issues.push(issue.padStart(3, '0'));
          break;
        }
      }
    }
  });

  if (numbers.length >= 7) {
    const numDraws = Math.floor(numbers.length / 7);
    const usedDates = dates.length >= numDraws
      ? dates.slice(0, numDraws)
      : Array.from({ length: numDraws }, (_, i) => {
          const month = Math.floor(i / 30) + 1;
          const day = (i % 30) + 1;
          return `${year}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
        });
    const usedIssues = issues.length >= numDraws
      ? issues.slice(0, numDraws)
      : Array.from({ length: numDraws }, (_, i) => String(i + 1).padStart(3, '0'));

    const draws: LotteryRecord[] = [];
    for (let i = 0; i < numDraws; i++) {
      const drawNums = numbers.slice(i * 7, (i + 1) * 7);
      if (drawNums.length === 7) {
        draws.push({
          Date: usedDates[i],
          Year: year,
          Issue: usedIssues[i],
          Num1: drawNums[0], Num2: drawNums[1], Num3: drawNums[2],
          Num4: drawNums[3], Num5: drawNums[4], Num6: drawNums[5],
          Special: drawNums[6],
          Special_Zodiac: getZodiacForCrawler(new Date(year, 0, 1), drawNums[6]),
        });
      }
    }
    if (draws.length > 0) return draws;
  }

  return null;
}

export function getLatestDateFromStorage(): Date | null {
  try {
    const data = localStorage.getItem('lottery_data');
    if (data) {
      const records = JSON.parse(data);
      if (records.length > 0) {
        const dates = records.map((r: { date: string }) => new Date(r.date));
        return new Date(Math.max(...dates.map((d: Date) => d.getTime())));
      }
    }
  } catch (error) {
    console.error('读取本地数据失败:', error);
  }
  return null;
}

export async function updateLotteryDataIncremental(
  onProgress?: (current: number, total: number, year: number) => void,
  onComplete?: (totalRecords: number) => void
): Promise<boolean> {
  const today = new Date();
  const latestLocal = getLatestDateFromStorage();
  const allNewData: LotteryRecord[] = [];

  if (latestLocal) {
    const startYear = latestLocal.getFullYear();
    for (let year = startYear; year <= today.getFullYear(); year++) {
      if (onProgress) onProgress(0, 100, year);
      const yearData = await fetchYearRecords(year);
      if (yearData) {
        const filtered = yearData.filter(r => new Date(r.Date) > latestLocal);
        allNewData.push(...filtered);
      }
      await sleep(1000);
    }
    if (onProgress) onProgress(100, 100, today.getFullYear());
  } else {
    const startYear = 2020;
    for (let year = startYear; year <= today.getFullYear(); year++) {
      if (onProgress) onProgress(0, 150, year);
      const yearData = await fetchYearRecords(year);
      if (yearData) allNewData.push(...yearData);
      await sleep(2000 + Math.random() * 3000);
    }
    if (onProgress) onProgress(100, 150, today.getFullYear());
  }

  if (allNewData.length > 0) {
    let finalData: any[] = [];
    try {
      const existingData = JSON.parse(localStorage.getItem('lottery_data') || '[]');
      finalData = [...existingData, ...allNewData];
    } catch {
      finalData = [...allNewData];
    }
    finalData = finalData.filter((record: LotteryRecord, index: number, self: LotteryRecord[]) =>
      index === self.findIndex((r: LotteryRecord) => r.Date === record.Date)
    ).sort((a: LotteryRecord, b: LotteryRecord) => a.Date.localeCompare(b.Date));
    localStorage.setItem('lottery_data', JSON.stringify(finalData));
    if (onComplete) onComplete(finalData.length);
    return true;
  }
  return false;
}

function getZodiacForCrawler(date: Date, number: number): string {
  return getZodiacByNumber(date, number);
}
