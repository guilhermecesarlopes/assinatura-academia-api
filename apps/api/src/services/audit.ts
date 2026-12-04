import type { AuditLogsQuery, AuditLogsResponse } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, desc, eq, schema, sql } from '@assinatura-academia/db';
import { z } from 'zod';
import { encodeOffsetCursor } from './pagination';

const MetadataSchema = z.record(z.string(), z.unknown());

const { auditLogs, users } = schema;

// Leitura da trilha de auditoria pelo admin. Sem dependência de HTTP. Mais recentes primeiro.
export async function listAuditLogs(
  db: Db,
  query: Omit<AuditLogsQuery, 'cursor'>,
  offset: number,
): Promise<AuditLogsResponse> {
  const rows = await db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      entity: auditLogs.entity,
      entityId: auditLogs.entityId,
      actorId: users.id,
      actorName: users.name,
      metadata: auditLogs.metadata,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorId))
    .where(
      and(
        query.entity ? eq(auditLogs.entity, query.entity) : undefined,
        query.entityId ? eq(auditLogs.entityId, query.entityId) : undefined,
        query.actorId ? eq(auditLogs.actorId, query.actorId) : undefined,
        // O regex do contrato só deixa [a-z_.]; o "_" do LIKE é escapado para valer literal.
        query.action
          ? sql`${auditLogs.action} LIKE ${`${query.action.replaceAll('_', '\_')}%`}`
          : undefined,
      ),
    )
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(query.limit + 1)
    .offset(offset);
  return {
    items: rows.slice(0, query.limit).map((r) => ({
      id: r.id,
      action: r.action,
      entity: r.entity,
      entityId: r.entityId,
      actor: r.actorId && r.actorName ? { id: r.actorId, name: r.actorName } : null,
      metadata: MetadataSchema.safeParse(r.metadata).data ?? null,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > query.limit ? encodeOffsetCursor(offset + query.limit) : null,
  };
}
