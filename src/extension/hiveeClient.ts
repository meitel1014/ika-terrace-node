import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const HIVEE_API_BASE = 'https://hivee.jp/api/v1';
const API_KEY_PATH = path.resolve(process.cwd(), 'data/credentials/hivee_apikey.txt');
const REQUEST_TIMEOUT_MS = 15_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── 応答スキーマ ─────────────────────────────────────────
// Hivee API v1 は「未知の項目は予告なく追加される」方針のため、使う項目だけを検証する
// （z.object は未知のキーを捨てる）。Replicant 用ではないので src/schemas/ には置かない。

const resolvedUrlSchema = z.object({
  type: z.string(),
  event_id: z.string().nullish(),
});

const hiveeCharacterSchema = z.object({
  /** タイトル。`splatoon` = スプラトゥーン3 / `smash_sp` = スマブラSP */
  content: z.string(),
  /** ゲーム内部名を英小文字にしたコード（例 `shooter_normal_00`） */
  code: z.string(),
  /** 日本語名（ログ用） */
  name: z.string(),
});

const hiveeAnswerSchema = z.object({
  /** 記入欄の質問文（主催者が設定したもの） */
  question: z.string(),
  /** 記入欄の種類。text / number / checkbox / characters */
  type: z.string(),
  /**
   * 主催者がこの記入欄を参加者一覧に公開しているか。
   * false の回答は本人と運営だけが見られる情報のため、配信に出してはならない（Hivee 利用条件）。
   */
  public: z.boolean(),
  /** 回答。自由記入・数値は 1 件、選択式は選んだ選択肢 */
  values: z.array(z.string()),
});

const hiveeEntrantSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  /** 配信管理で設定した配信用の表示名。API キーありの場合のみ。未設定は null */
  stream_name: z.string().nullish(),
  is_team: z.boolean(),
  /** 本人が公開プロフィールに登録した X の ID（`@` なし）。未登録・ゲスト・退会済みは null */
  x_handle: z.string().nullish(),
  /** チームのメンバーの参加者 ID。メンバー本人も同じ応答に個人エントリーとして含まれる */
  member_ids: z.array(z.string()),
  /** 参加登録で回答した使用ブキ（最大3、先頭がメイン）。チーム自身は常に空 */
  characters: z.array(hiveeCharacterSchema),
  /**
   * 参加者記入欄の回答（未回答の欄は含まない）。「チームで1つ」の欄はチーム自身のエントリーに付く。
   * 「参加者情報の参照を許可する」で発行した API キーでのみ返り、それ以外は null。
   */
  answers: z.array(hiveeAnswerSchema).nullish(),
});

export type HiveeCharacter = z.infer<typeof hiveeCharacterSchema>;
export type HiveeAnswer = z.infer<typeof hiveeAnswerSchema>;
export type HiveeEntrant = z.infer<typeof hiveeEntrantSchema>;

const envelope = <T extends z.ZodTypeAny>(data: T) => z.object({ data });

// ── APIキー ─────────────────────────────────────────────

type Log = { warn(...args: unknown[]): void };

/**
 * data/credentials/hivee_apikey.txt から API キーを読む（前後の空白・改行は除去）。
 * キーの値はログ・例外メッセージに一切含めない。未配置・空の場合は null。
 */
export function readHiveeApiKey(log: Log): string | null {
  if (!fs.existsSync(API_KEY_PATH)) {
    log.warn('[hiveeClient] data/credentials/hivee_apikey.txt が見つかりません');
    return null;
  }
  const key = fs.readFileSync(API_KEY_PATH, 'utf-8').trim();
  if (!key) {
    log.warn('[hiveeClient] data/credentials/hivee_apikey.txt が空です');
    return null;
  }
  return key;
}

// ── 呼び出し ─────────────────────────────────────────────

/** RFC 9457 problem+json からエラー説明を組み立てる（本文が読めなければステータスのみ）。 */
async function describeError(res: Response): Promise<string> {
  const problem = (await res.json().catch(() => null)) as { title?: string; detail?: string } | null;
  const parts = [`HTTP ${res.status}`];
  if (problem?.title) parts.push(problem.title);
  if (problem?.detail) parts.push(problem.detail);
  if (res.status === 429) parts.push(`Retry-After=${res.headers.get('Retry-After') ?? '?'}s`);
  return parts.join(' / ');
}

async function hiveeGet<T extends z.ZodTypeAny>(
  apiPath: string,
  apiKey: string,
  schema: T,
): Promise<z.infer<T>> {
  const res = await fetch(`${HIVEE_API_BASE}${apiPath}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`[hiveeClient] GET ${apiPath} 失敗: ${await describeError(res)}`);
  }
  return envelope(schema).parse(await res.json()).data;
}

/**
 * data/hivee.json の eventUrl をイベントIDに解決する。
 * UUID ならそのまま使い、URL（短縮URL・`?p=` 付き含む）は `GET /resolve` で変換する。
 */
export async function resolveEventId(eventUrl: string, apiKey: string): Promise<string> {
  if (UUID_PATTERN.test(eventUrl)) return eventUrl;

  const resolved = await hiveeGet(`/resolve?url=${encodeURIComponent(eventUrl)}`, apiKey, resolvedUrlSchema);
  if (resolved.type !== 'event' || !resolved.event_id) {
    throw new Error(`[hiveeClient] eventUrl がイベントのURLではありません（type=${resolved.type}）`);
  }
  return resolved.event_id;
}

/** イベントの出場者（チーム + 個人）を全件取得する。ページネーションは無い。 */
export async function fetchEntrants(eventId: string, apiKey: string): Promise<HiveeEntrant[]> {
  return hiveeGet(`/events/${encodeURIComponent(eventId)}/entrants`, apiKey, z.array(hiveeEntrantSchema));
}
