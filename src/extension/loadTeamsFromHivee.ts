import { loadHiveeConfig } from './hiveeConfig';
import { readHiveeApiKey, resolveEventId, fetchEntrants, type HiveeEntrant } from './hiveeClient';
import { loadWeaponAliasMap, buildHiveeCodeMap, resolveWeaponIdsFromHiveeCodes } from './weaponAliases';
import type { TeamsPool, Team, Player } from '../schemas';

type Log = {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

const PLAYERS_PER_TEAM = 4;

/** 不足枠用。Replicant 内で同一参照を共有しないよう毎回新しく作る。 */
function emptyPlayer(): Player {
  return { name: '', xId: '', weapons: [] };
}

/** stream_name（配信用の表示名）を優先し、未設定・空なら display_name を使う。 */
function preferStreamName(entrant: HiveeEntrant): string {
  return entrant.stream_name?.trim() || entrant.display_name.trim();
}

/**
 * Hivee のメンバー（個人エントリー）を Player に変換する。
 * X ID は API v1 に無いため空文字（Hivee に追加要望済み）。
 */
function toPlayer(member: HiveeEntrant, codeMap: Map<string, string>, log: Log): Player {
  const splatoonWeapons = member.characters.filter((c) => c.content === 'splatoon');
  return {
    name: preferStreamName(member),
    xId: '',
    weapons: resolveWeaponIdsFromHiveeCodes(splatoonWeapons, codeMap, log),
  };
}

/**
 * data/hivee.json で指定した Hivee イベントの出場者から TeamsPool を構築する。
 *
 * - `is_team` のエントリーだけをチームとし、API が返した順に `"1"`, `"2"`, ... の ID を振る
 * - メンバーは `member_ids` の先頭 4 人。5 人目以降はログ警告のうえ捨て、不足分は空のプレイヤーで埋める
 * - 意気込み（comment）は API v1 に無いため空文字
 *
 * 設定・キー未配置、通信・認証エラー、チーム 0 件のいずれでも null を返す
 * （呼び出し側は teamsPool を変更しない / 次の取得元へフォールバックする）。
 */
export async function loadTeamsFromHivee(log: Log): Promise<TeamsPool | null> {
  try {
    const config = loadHiveeConfig(log);
    if (!config) return null;

    const apiKey = readHiveeApiKey(log);
    if (!apiKey) return null;

    const eventId = await resolveEventId(config.eventUrl, apiKey);
    const entrants = await fetchEntrants(eventId, apiKey);
    const entrantById = new Map(entrants.map((e) => [e.id, e]));
    const codeMap = buildHiveeCodeMap(loadWeaponAliasMap());

    const pool: TeamsPool = [];

    for (const entrant of entrants) {
      if (!entrant.is_team) continue;

      const teamName = entrant.display_name.trim();
      if (!teamName) continue;

      if (entrant.member_ids.length > PLAYERS_PER_TEAM) {
        log.warn(
          `[loadTeamsFromHivee] チーム「${teamName}」のメンバーが ${entrant.member_ids.length} 人います。` +
          `先頭 ${PLAYERS_PER_TEAM} 人のみ読み込みます`,
        );
      }

      const players = Array.from({ length: PLAYERS_PER_TEAM }, (_, i): Player => {
        const memberId = entrant.member_ids[i];
        if (!memberId) return emptyPlayer();
        const member = entrantById.get(memberId);
        if (!member) {
          log.warn(`[loadTeamsFromHivee] チーム「${teamName}」のメンバー ${memberId} が出場者一覧に見つかりません`);
          return emptyPlayer();
        }
        return toPlayer(member, codeMap, log);
      }) as [Player, Player, Player, Player];

      const team: Team = {
        id: String(pool.length + 1),
        name: teamName,
        viewname: preferStreamName(entrant),
        comment: '',
        players,
      };
      pool.push(team);
    }

    if (pool.length === 0) {
      log.warn('[loadTeamsFromHivee] チームが 0 件のため読み込みを中止しました');
      return null;
    }

    return pool;
  } catch (e) {
    log.error('[loadTeamsFromHivee] Hivee からの読み込みに失敗しました:', e);
    return null;
  }
}
