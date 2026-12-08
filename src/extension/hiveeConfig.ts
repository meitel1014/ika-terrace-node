import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const HIVEE_JSON_PATH = path.resolve(process.cwd(), 'data/hivee.json');

/**
 * `eventUrl` には Hivee のイベントURL（短縮URL・`?p=` 付き可）またはイベントID（UUID）を書く。
 * どちらの形でも hiveeClient の resolveEventId でイベントIDに解決する。
 */
const hiveeConfigSchema = z.object({
  eventUrl: z.string().trim().min(1),
});

export type HiveeConfig = z.infer<typeof hiveeConfigSchema>;

type Log = { warn(...args: unknown[]): void };

/** data/hivee.json を読み、対象イベントの参照情報を返す。読み込み・検証に失敗した場合は null。 */
export function loadHiveeConfig(log: Log): HiveeConfig | null {
  if (!fs.existsSync(HIVEE_JSON_PATH)) {
    log.warn('[hiveeConfig] data/hivee.json が見つかりません');
    return null;
  }

  try {
    const raw: unknown = JSON.parse(fs.readFileSync(HIVEE_JSON_PATH, 'utf-8'));
    return hiveeConfigSchema.parse(raw);
  } catch (e) {
    log.warn('[hiveeConfig] data/hivee.json の読み込みに失敗しました:', e);
    return null;
  }
}
