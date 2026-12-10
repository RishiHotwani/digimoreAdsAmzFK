import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { Db } from '../../db/tx';
import { withTx } from '../../db/tx';
import { AmazonAdsClient } from '../../integrations/amazon-ads/ads-client';
import { idString, parseJsonSafeIds } from '../../integrations/amazon-ads/safe-json';
import { logger } from '../../utils/logger';

/**
 * Entity snapshots from the Exports API (campaigns, ad groups, targets incl. negatives, ads) and change detection.
 * Each run compares the export with the open snapshot rows (SCD2 in snap_entity) and writes one change_events row
 * per changed field. The first run for an entity type is a silent baseline (no "created" flood).
 *
 * Delivery status is tracked for campaigns and ads only: account-wide events (e.g. a payment failure) flip it on
 * every target, which would bury real optimisation work in noise.
 */

export type ExportKind = 'campaigns' | 'adGroups' | 'targets' | 'ads';
type AdProduct = 'SP' | 'SB' | 'SD';
type EntityType = 'campaign' | 'ad_group' | 'keyword' | 'target' | 'negative_keyword' | 'campaign_negative_keyword' | 'negative_target' | 'campaign_negative_target' | 'ad';

export type SnapRow = {
  ad_product: AdProduct; entity_type: EntityType; entity_id: string; campaign_id: string | null; ad_group_id: string | null;
  label: string | null; state: string | null; attrs: Record<string, unknown>; effective_at: string | null;
};

const EXPORT_VND: Record<ExportKind, string> = { campaigns: 'campaignsexport', adGroups: 'adgroupsexport', targets: 'targetsexport', ads: 'adsexport' };
const AD_PRODUCT: Record<string, AdProduct> = { SPONSORED_PRODUCTS: 'SP', SPONSORED_BRANDS: 'SB', SPONSORED_DISPLAY: 'SD' };
const KIND_ENTITY_TYPES: Record<ExportKind, EntityType[]> = {
  campaigns: ['campaign'], adGroups: ['ad_group'], ads: ['ad'],
  targets: ['keyword', 'target', 'negative_keyword', 'campaign_negative_keyword', 'negative_target', 'campaign_negative_target']
};

type Raw = Record<string, any>;
const reasons = (r: Raw) => [...(r.deliveryReasons ?? [])].sort();

export function normaliseExportRow(kind: ExportKind, r: Raw): SnapRow | null {
  const ad_product = AD_PRODUCT[r.adProduct];
  if (!ad_product) return null;
  const base = { ad_product, campaign_id: idString(r.campaignId), ad_group_id: idString(r.adGroupId), state: r.state ?? null, effective_at: r.lastUpdatedDateTime ?? null };

  if (kind === 'campaigns') {
    const placements: Record<string, number> = {};
    for (const p of r.optimization?.placementBidAdjustments ?? []) placements[p.placement] = p.percentage;
    return {
      ...base, entity_type: 'campaign', entity_id: String(r.campaignId), label: r.name ?? null,
      attrs: {
        name: r.name ?? null, state: r.state ?? null,
        budget: r.budgetCaps?.budgetValue?.monetaryBudget?.amount ?? null, budgetPeriod: r.budgetCaps?.recurrenceTimePeriod ?? null,
        bidStrategy: r.optimization?.bidStrategy ?? null, placementAdjustments: placements,
        portfolioId: idString(r.portfolioId), endDate: r.endDate ?? null,
        deliveryStatus: r.deliveryStatus ?? null, deliveryReasons: reasons(r)
      }
    };
  }
  if (kind === 'adGroups') {
    return { ...base, entity_type: 'ad_group', entity_id: String(r.adGroupId), label: r.name ?? null, attrs: { name: r.name ?? null, state: r.state ?? null, defaultBid: r.bid?.defaultBid ?? null } };
  }
  if (kind === 'targets') {
    const d = r.targetDetails ?? {};
    const isKeyword = r.targetType === 'KEYWORD';
    const campaignLevel = r.targetLevel === 'CAMPAIGN';
    const entity_type: EntityType = r.negative
      ? (isKeyword ? (campaignLevel ? 'campaign_negative_keyword' : 'negative_keyword') : (campaignLevel ? 'campaign_negative_target' : 'negative_target'))
      : (isKeyword ? 'keyword' : 'target');
    const label = d.keyword ?? d.asin ?? d.productResolved ?? d.productCategoryResolved ?? d.productBrandResolved ?? d.audienceResolved ?? d.matchType ?? r.targetType ?? null;
    return {
      ...base, entity_type, entity_id: String(r.targetId), label,
      attrs: { state: r.state ?? null, bid: r.bid?.bid ?? null, matchType: d.matchType ?? null, targetType: r.targetType ?? null, details: d }
    };
  }
  // ads
  const asins = (r.creative?.products ?? []).map((p: Raw) => p.productId).filter(Boolean);
  return {
    ...base, entity_type: 'ad', entity_id: String(r.adId), label: asins.join(',') || r.name || null,
    attrs: { state: r.state ?? null, adType: r.adType ?? null, asins, deliveryStatus: r.deliveryStatus ?? null, deliveryReasons: reasons(r) }
  };
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${stableStringify((v as Raw)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export const attrsHash = (attrs: Record<string, unknown>) => createHash('sha1').update(stableStringify(attrs)).digest('hex');

const NEGATIVE_TYPES = new Set<EntityType>(['negative_keyword', 'campaign_negative_keyword', 'negative_target', 'campaign_negative_target']);

export function categorise(entityType: string, action: 'created' | 'removed' | 'changed', field: string | null): string {
  if (NEGATIVE_TYPES.has(entityType as EntityType) && action !== 'changed') return 'negative';
  if (action !== 'changed') return entityType === 'keyword' || entityType === 'target' ? 'targeting' : 'structure';
  switch (field) {
    case 'budget': case 'budgetPeriod': return 'budget';
    case 'bid': case 'defaultBid': case 'bidStrategy': return 'bid';
    case 'placementAdjustments': return 'placement';
    case 'state': return NEGATIVE_TYPES.has(entityType as EntityType) ? 'negative' : 'state';
    case 'deliveryStatus': case 'deliveryReasons': return 'delivery';
    case 'name': case 'portfolioId': case 'endDate': case 'adType': case 'asins': return 'structure';
    case 'matchType': case 'details': case 'targetType': return 'targeting';
    default: return 'other';
  }
}

export type ChangeEvent = {
  ad_product: string; entity_type: string; entity_id: string; campaign_id: string | null; ad_group_id: string | null; entity_label: string | null;
  action: 'created' | 'removed' | 'changed'; field: string | null; before_value: unknown; after_value: unknown; category: string; effective_at: string | null;
};

/** Pure diff between the previously open snapshot rows and the latest export rows. */
export function diffSnapshots(previous: Map<string, { attrs: Record<string, unknown>; label: string | null; campaign_id: string | null; ad_group_id: string | null; ad_product: string; entity_type: string; entity_id: string }>, latest: SnapRow[], baseline: boolean) {
  const changes: ChangeEvent[] = [];
  const upserts: SnapRow[] = [];
  const seen = new Set<string>();
  for (const row of latest) {
    const key = `${row.ad_product}|${row.entity_type}|${row.entity_id}`;
    seen.add(key);
    const prev = previous.get(key);
    if (!prev) {
      upserts.push(row);
      if (!baseline) changes.push({ ...pick(row), action: 'created', field: null, before_value: null, after_value: row.attrs, category: categorise(row.entity_type, 'created', null), effective_at: row.effective_at });
      continue;
    }
    if (attrsHash(prev.attrs) === attrsHash(row.attrs)) continue;
    upserts.push(row);
    for (const field of new Set([...Object.keys(prev.attrs), ...Object.keys(row.attrs)])) {
      const before = prev.attrs[field] ?? null, after = row.attrs[field] ?? null;
      if (stableStringify(before) === stableStringify(after)) continue;
      changes.push({ ...pick(row), action: 'changed', field, before_value: before, after_value: after, category: categorise(row.entity_type, 'changed', field), effective_at: row.effective_at });
    }
  }
  const removed = [...previous.entries()].filter(([k]) => !seen.has(k)).map(([, v]) => v);
  for (const r of removed) changes.push({ ad_product: r.ad_product, entity_type: r.entity_type, entity_id: r.entity_id, campaign_id: r.campaign_id, ad_group_id: r.ad_group_id, entity_label: r.label, action: 'removed', field: null, before_value: r.attrs, after_value: null, category: categorise(r.entity_type, 'removed', null), effective_at: null });
  return { changes, upserts, removed };
}

function pick(r: SnapRow) {
  return { ad_product: r.ad_product, entity_type: r.entity_type, entity_id: r.entity_id, campaign_id: r.campaign_id, ad_group_id: r.ad_group_id, entity_label: r.label };
}

export class SnapshotService {
  constructor(private readonly db: Db, private readonly client = new AmazonAdsClient()) {}

  async fetchExport(profileId: string, kind: ExportKind): Promise<Raw[]> {
    const vnd = `application/vnd.${EXPORT_VND[kind]}.v1+json`;
    const created = await this.client.request<{ exportId: string }>(`/${kind}/export`, {
      method: 'POST', profileId, body: { adProductFilter: ['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS', 'SPONSORED_DISPLAY'] }, headers: { 'Content-Type': vnd, Accept: vnd }
    });
    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, Math.min(15_000, 3000 + i * 1000)));
      const st = await this.client.request<{ status: string; url?: string; error?: unknown }>(`/exports/${created.exportId}`, { profileId, headers: { Accept: vnd } });
      if (st.status === 'COMPLETED' && st.url) {
        const buf = Buffer.from(await (await fetch(st.url)).arrayBuffer());
        let raw = buf; try { raw = gunzipSync(buf); } catch { /* plain */ }
        return parseJsonSafeIds<Raw[]>(raw.toString('utf8'));
      }
      if (st.status === 'FAILED') throw new Error(`Export ${kind} failed: ${JSON.stringify(st.error ?? st)}`);
    }
    throw new Error(`Export ${kind} timed out`);
  }

  async run(profileId: string, kind: ExportKind): Promise<{ entities: number; changes: number; baseline: boolean }> {
    const startedAt = new Date();
    try {
      const latest = (await this.fetchExport(profileId, kind)).map(r => normaliseExportRow(kind, r)).filter((r): r is SnapRow => r !== null);
      const types = KIND_ENTITY_TYPES[kind];
      const result = await withTx(this.db, async tx => {
        const prevRows = (await tx.query(
          `SELECT id, ad_product, entity_type, entity_id, campaign_id, ad_group_id, label, attrs FROM snap_entity
           WHERE profile_id=$1 AND entity_type = ANY($2::text[]) AND valid_to IS NULL`, [profileId, types])).rows;
        const baseline = prevRows.length === 0;
        const previous = new Map(prevRows.map(r => [`${r.ad_product}|${r.entity_type}|${r.entity_id}`, r]));
        const { changes, upserts, removed } = diffSnapshots(previous, latest, baseline);
        const now = startedAt.toISOString();

        const toClose = [...upserts.map(u => previous.get(`${u.ad_product}|${u.entity_type}|${u.entity_id}`)?.id), ...removed.map(r => (r as Raw).id)].filter(Boolean);
        if (toClose.length) await tx.query(`UPDATE snap_entity SET valid_to=$1 WHERE id = ANY($2::bigint[])`, [now, toClose]);
        for (let i = 0; i < upserts.length; i += 5000) {
          const chunk = upserts.slice(i, i + 5000).map(u => ({ ...u, profile_id: profileId, attrs_hash: attrsHash(u.attrs), valid_from: now }));
          await tx.query(
            `INSERT INTO snap_entity (profile_id, ad_product, entity_type, entity_id, campaign_id, ad_group_id, label, state, attrs, attrs_hash, valid_from)
             SELECT profile_id, ad_product, entity_type, entity_id, campaign_id, ad_group_id, label, state, attrs, attrs_hash, valid_from
             FROM json_populate_recordset(NULL::snap_entity, $1::json)`, [JSON.stringify(chunk)]);
        }
        for (let i = 0; i < changes.length; i += 5000) {
          const chunk = changes.slice(i, i + 5000).map(c => ({ ...c, profile_id: profileId, source: 'snapshot', detected_at: now, before_value: c.before_value, after_value: c.after_value }));
          await tx.query(
            `INSERT INTO change_events (profile_id, detected_at, effective_at, source, ad_product, entity_type, entity_id, campaign_id, ad_group_id, entity_label, action, field, before_value, after_value, category)
             SELECT profile_id, detected_at, effective_at, source, ad_product, entity_type, entity_id, campaign_id, ad_group_id, entity_label, action, field, before_value, after_value, category
             FROM json_populate_recordset(NULL::change_events, $1::json)`, [JSON.stringify(chunk)]);
        }
        await tx.query(
          `INSERT INTO sync_status (profile_id, source, last_success_at, last_attempt_at, details) VALUES ($1,$2,NOW(),NOW(),$3::jsonb)
           ON CONFLICT (profile_id, source) DO UPDATE SET last_success_at=NOW(), last_attempt_at=NOW(), last_error=NULL, details=EXCLUDED.details`,
          [profileId, `snapshot:${kind}`, JSON.stringify({ entities: latest.length, changes: changes.length, baseline })]);
        return { entities: latest.length, changes: changes.length, baseline };
      });
      logger.info({ profileId, kind, ...result }, 'snapshot complete');
      return result;
    } catch (err) {
      await this.db.query(
        `INSERT INTO sync_status (profile_id, source, last_attempt_at, last_error) VALUES ($1,$2,NOW(),$3)
         ON CONFLICT (profile_id, source) DO UPDATE SET last_attempt_at=NOW(), last_error=EXCLUDED.last_error`,
        [profileId, `snapshot:${kind}`, err instanceof Error ? err.message.slice(0, 1000) : String(err)]);
      throw err;
    }
  }
}
