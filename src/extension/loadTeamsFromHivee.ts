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

/** Hivee のメンバー（個人エントリー）を Player に変換する。 */
function toPlayer(member: HiveeEntrant, codeMap: Map<string, string>, log: Log): Player {
  const splatoonWeapons = member.characters.filter((c) => c.content === 'splatoon');
  return {
    name: preferStreamName(member),
    xId: member.x_handle?.trim() ?? '',
    weapons: resolveWeaponIdsFromHiveeCodes(splatoonWeapons, codeMap, log),
  };
}

/**
 * 意気込みの記入欄か。主催者が付ける質問文（例「意気込み・コメント等」）は大会ごとに変わりうるため、
 * スプレッドシート連携の列判定と同じく「意気込み」「コメント」の部分一致で拾う。
 */
function isCommentQuestion(question: string): boolean {
  return question.includes('意気込み') || question.includes('コメント');
}

type CommentResult = { text: string; hiddenByPrivacy: boolean };

/**
 * チームの意気込みを記入欄の回答から取り出す。
 * 「チームで1つ」の記入欄はチーム自身のエントリーに付くため、チームを優先し、
 * 無ければメンバー（member_ids の順）で最初に公開回答がある人のものを使う。
 * 参加者一覧に非公開（`public: false`）の回答は配信に出してはならないため採用しない。
 */
function resolveComment(team: HiveeEntrant, members: HiveeEntrant[]): CommentResult {
  let hiddenByPrivacy = false;
  for (const entrant of [team, ...members]) {
    const answer = entrant.answers?.find((a) => isCommentQuestion(a.question));
    if (!answer) continue;
    if (!answer.public) {
      hiddenByPrivacy = true;
      continue;
    }
    const text = answer.values.join(' ').trim();
    if (text) return { text, hiddenByPrivacy: false };
  }
  return { text: '', hiddenByPrivacy };
}

/**
 * data/hivee.json で指定した Hivee イベントの出場者から TeamsPool を構築する。
 *
 * - `is_team` のエントリーだけをチームとし、API が返した順に `"1"`, `"2"`, ... の ID を振る
 * - メンバーは `member_ids` の先頭 4 人。5 人目以降はログ警告のうえ捨て、不足分は空のプレイヤーで埋める
 * - X ID はメンバーの `x_handle`、意気込みは記入欄の回答のうち公開されているもの（resolveComment 参照）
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

    // answers は「参加者情報の参照を許可する」で発行したキーでのみ返る（それ以外は全員 null）
    if (entrants.length > 0 && entrants.every((e) => e.answers == null)) {
      log.warn(
        '[loadTeamsFromHivee] 記入欄の回答（answers）が取得できません。意気込みは空になります。' +
        'API キーを「参加者情報の参照を許可する」を選択して発行し直してください',
      );
    }

    const pool: TeamsPool = [];
    const teamsWithPrivateComment: string[] = [];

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

      const members = entrant.member_ids.slice(0, PLAYERS_PER_TEAM).map((memberId) => {
        const member = entrantById.get(memberId);
        if (!member) {
          log.warn(`[loadTeamsFromHivee] チーム「${teamName}」のメンバー ${memberId} が出場者一覧に見つかりません`);
        }
        return member;
      });

      const players = Array.from({ length: PLAYERS_PER_TEAM }, (_, i): Player => {
        const member = members[i];
        return member ? toPlayer(member, codeMap, log) : emptyPlayer();
      }) as [Player, Player, Player, Player];

      const comment = resolveComment(entrant, members.filter((m) => m !== undefined));
      if (comment.hiddenByPrivacy) teamsWithPrivateComment.push(teamName);

      const team: Team = {
        id: String(pool.length + 1),
        name: teamName,
        viewname: preferStreamName(entrant),
        comment: comment.text,
        players,
      };
      pool.push(team);
    }

    if (teamsWithPrivateComment.length > 0) {
      log.warn(
        `[loadTeamsFromHivee] 意気込みの記入欄が参加者一覧に非公開のため、${teamsWithPrivateComment.length} チームの意気込みを読み込みませんでした` +
        `（${teamsWithPrivateComment.join(', ')}）。Hivee で記入欄の「参加者一覧に公開」を有効にしてください`,
      );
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
