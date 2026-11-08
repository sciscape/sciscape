import { Invalid, hash } from "@sci/protocol";
import type { ObjectValue, Publication } from "@sci/protocol";
import postgres from "postgres";
export interface Claim {
  id: string;
  public_key: ObjectValue;
  account_type: string;
  account_id: string;
  record: Uint8Array;
  signature: Uint8Array;
  expires: string;
  qualifying: boolean;
}
export interface State {
  exists: boolean;
  blocked: boolean;
  accepted_at: string | null;
  public_key?: ObjectValue;
  metadata?: ObjectValue;
  descriptors: string[];
}
export interface Repository {
  allowWrite(ip: string): Promise<boolean>;
  acquire(id: string, token: string, ip: string): Promise<boolean>;
  release(id: string, token: string): Promise<void>;
  state(id: string): Promise<State>;
  prefix(prefix: string): Promise<{ id: string; title: string | null }[]>;
  admit(
    p: Publication,
    descriptors: string[],
    claims: Claim[],
    token: string,
  ): Promise<ObjectValue>;
  revoke(x: string, raw: Uint8Array, sig: Uint8Array): Promise<void>;
  revocation(x: string, file: string): Promise<Uint8Array | null>;
  proofs(id: string): Promise<Uint8Array | null>;
  timestampSignature(id: string): Promise<Uint8Array | null>;
  retainProofs(
    id: string,
    signatureHash: string,
    proofs: { digest: string; raw: Uint8Array; result: ObjectValue }[],
  ): Promise<number>;
  report(
    id: string,
    kind: string,
    descriptor: string | null,
    reason: string,
  ): Promise<string>;
}
export class Database implements Repository {
  constructor(readonly sql: postgres.Sql) {}
  private async q(
    query: string,
    params: (string | number | boolean | null)[] = [],
  ): Promise<ObjectValue[]> {
    return (await this.sql.unsafe(query, params)) as unknown as ObjectValue[];
  }
  async allowWrite(ip: string): Promise<boolean> {
    const rows = await this.q(
      `insert into sciscape_private.rate_limits(bucket,next_allowed) values('write:'||$1,clock_timestamp()+interval '1 second') on conflict(bucket) do update set next_allowed=excluded.next_allowed where sciscape_private.rate_limits.next_allowed<=clock_timestamp() returning bucket`,
      [ip],
    );
    return rows.length > 0;
  }
  async acquire(id: string, token: string, ip: string): Promise<boolean> {
    return (
      (
        await this.q("select sciscape_private.acquire($1,$2::uuid,$3) as ok", [
          id,
          token,
          ip,
        ])
      )[0].ok === true
    );
  }
  async release(id: string, token: string): Promise<void> {
    await this.q(
      "delete from sciscape_private.verification_locks where publication_id=$1 and owner=$2::uuid",
      [id, token],
    );
  }
  async state(id: string): Promise<State> {
    const rows = await this.q(
      `select p.*,sciscape_private.blocked(p.id,p.public_key->>'x') as blocked from sciscape_private.publications p where id=$1`,
      [id],
    );
    if (!rows.length) {
      const block = await this.q(
        "select sciscape_private.blocked($1,'') as blocked",
        [id],
      );
      return {
        exists: false,
        blocked: block[0].blocked === true,
        accepted_at: null,
        descriptors: [],
      };
    }
    const p = rows[0];
    if (p.blocked)
      return {
        exists: true,
        blocked: true,
        accepted_at: null,
        descriptors: [],
      };
    const locations = await this.q(
      `select descriptor from sciscape_private.locations l where publication_id=$1 and retrieval_status='available' and not exists(select 1 from sciscape_private.active_blocks b where b.target_type='source' and b.target_value=l.descriptor) order by descriptor`,
      [id],
    );
    return {
      exists: true,
      blocked: false,
      accepted_at: p.accepted_at?.toISOString() ?? null,
      public_key: p.public_key,
      metadata: p.metadata,
      descriptors: locations.map((l) => l.descriptor as string),
    };
  }
  async prefix(
    prefix: string,
  ): Promise<{ id: string; title: string | null }[]> {
    return (await this.q(
      "select id,metadata->>'title' as title from sciscape_private.visible where starts_with(id,$1) order by id limit 21",
      [prefix],
    )) as { id: string; title: string | null }[];
  }
  async admit(
    p: Publication,
    descriptors: string[],
    claims: Claim[],
    token: string,
  ): Promise<ObjectValue> {
    return (await this.sql.begin(async (tx) => {
      // All admission/revocation/moderation writes take this lock first. No network inside transaction.
      await tx`select pg_advisory_xact_lock(719320101)`;
      const locks =
        await tx`select 1 from sciscape_private.verification_locks where publication_id=${p.id} and owner=${token}::uuid and expires>clock_timestamp() for update`;
      if (!locks.length) throw new Error("verification_lease_expired");
      const revoked =
        (
          await tx`select 1 from sciscape_private.revocations where x=${p.manifest.public_key.x}`
        ).length > 0;
      for (const c of revoked ? [] : claims)
        await tx`insert into sciscape_private.account_claims(id,public_key,account_type,account_id,record,signature,expires,checked_at,qualifying) values(${c.id},${tx.json(c.public_key)},${c.account_type},${c.account_id},${Buffer.from(c.record)},${Buffer.from(c.signature)},${c.expires}::timestamptz,clock_timestamp(),${c.qualifying}) on conflict(id) do update set checked_at=excluded.checked_at`;
      const blocked =
        await tx`select sciscape_private.blocked(${p.id},${p.manifest.public_key.x}) as blocked`;
      if (blocked[0].blocked) throw new Error("blocked");
      const eligible =
        await tx`select id from sciscape_private.account_claims where public_key->>'x'=${p.manifest.public_key.x} and qualifying and expires>clock_timestamp()`;
      await tx`insert into sciscape_private.publications(id,public_key) values(${p.id},${tx.json({ ...p.manifest.public_key })}) on conflict(id) do nothing`;
      const old =
        await tx`select * from sciscape_private.publications where id=${p.id} for update`;
      if (old[0].public_key.x !== p.manifest.public_key.x)
        throw new Error("signer_conflict");
      let recorded = 0;
      for (const descriptor of descriptors) {
        const blockedSource =
          await tx`select 1 from sciscape_private.active_blocks where target_type='source' and target_value=${descriptor}`;
        if (blockedSource.length) continue;
        await tx`insert into sciscape_private.locations(publication_id,descriptor) values(${p.id},${descriptor}) on conflict(publication_id,descriptor) do update set verified_at=clock_timestamp(),checked_at=clock_timestamp(),retrieval_status='available'`;
        recorded++;
      }
      if (!recorded) throw new Error("no_permitted_sources");
      let admitted = false;
      if (!old[0].accepted_at && !revoked && eligible.length) {
        await tx`update sciscape_private.publications set accepted_at=clock_timestamp(),manifest=${Buffer.from(p.entries["manifest.json"])},signature=${Buffer.from(p.entries["manifest.json.sig"])},sci_json=${Buffer.from(p.entries["sci.json"])},metadata=${tx.json(p.metadata)} where id=${p.id}`;
        for (const c of eligible)
          await tx`insert into sciscape_private.admission_claims values(${p.id},${c.id}) on conflict do nothing`;
        await tx`insert into sciscape_private.jobs(kind,work_key,input) values('timestamp',${"timestamp:" + p.id},${tx.json({ id: p.id })}) on conflict(work_key) do nothing`;
        admitted = true;
      }
      const row = (
        await tx`select accepted_at from sciscape_private.publications where id=${p.id}`
      )[0];
      return {
        id: p.id,
        status: row.accepted_at ? "accepted" : "locations_recorded",
        accepted_at: row.accepted_at?.toISOString() ?? null,
        new_admission: admitted,
        ...(row.accepted_at
          ? {}
          : {
              reason: revoked ? "revoked_key" : "no_qualifying_association",
              message: revoked
                ? "Locations registered; key revocation prevents new admission."
                : "Locations registered; catalog admission requires a current qualifying domain association.",
            }),
      };
    })) as ObjectValue;
  }
  async revoke(x: string, raw: Uint8Array, sig: Uint8Array): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(719320101)`;
      await tx`insert into sciscape_private.revocations(x,record,signature) values(${x},${Buffer.from(raw)},${Buffer.from(sig)}) on conflict(x) do nothing`;
    });
  }
  async revocation(x: string, file: string): Promise<Uint8Array | null> {
    const rows = await this.q(
      "select record,signature from sciscape_private.revocations where x=$1",
      [x],
    );
    if (!rows.length) return null;
    return file === "revocation.json"
      ? rows[0].record
      : file === "revocation.json.sig"
        ? rows[0].signature
        : null;
  }
  async proofs(id: string): Promise<Uint8Array | null> {
    const s = await this.state(id);
    if (s.blocked) return null;
    const rows = await this.q(
      "select proof from sciscape_private.timestamp_proofs where publication_id=$1 order by digest",
      [id],
    );
    return rows.length
      ? Buffer.concat(rows.map((r) => r.proof as Buffer))
      : null;
  }
  async timestampSignature(id: string): Promise<Uint8Array | null> {
    const rows = await this.q(
      "select signature from sciscape_private.publications where id=$1 and accepted_at is not null",
      [id],
    );
    return rows[0]?.signature ?? null;
  }
  async retainProofs(
    id: string,
    signatureHash: string,
    proofs: { digest: string; raw: Uint8Array; result: ObjectValue }[],
  ): Promise<number> {
    return (await this.sql.begin(async (tx) => {
      await tx`select id from sciscape_private.publications where id=${id} and accepted_at is not null for update`;
      let count = Number(
          (
            await tx`select count(*) as count from sciscape_private.timestamp_proofs where publication_id=${id}`
          )[0].count,
        ),
        retained = 0;
      for (const proof of proofs) {
        if (
          (
            await tx`select 1 from sciscape_private.timestamp_proofs where digest=${proof.digest} and publication_id=${id}`
          ).length
        ) {
          retained++;
          continue;
        }
        if (count >= 4) continue;
        await tx`insert into sciscape_private.timestamp_proofs(digest,publication_id,signature_hash,proof,trust_result) values(${proof.digest},${id},${signatureHash},${Buffer.from(proof.raw)},${tx.json(proof.result)}) on conflict(digest) do nothing`;
        count++;
        retained++;
      }
      return retained;
    })) as number;
  }
  async report(
    id: string,
    kind: string,
    descriptor: string | null,
    reason: string,
  ): Promise<string> {
    return this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(719320101)`;
      const registered =
        await tx`select id from sciscape_private.publications where id=${id} and (${kind}='content' or exists(select 1 from sciscape_private.locations where publication_id=${id} and descriptor=${descriptor}))`;
      if (!registered.length)
        throw new Invalid("unknown publication or registered mirror");
      const existing =
        await tx`select id from sciscape_private.reports where publication_id=${id} and kind=${kind} and descriptor is not distinct from ${descriptor} and reason=${reason} and review_state='open' and created_at>clock_timestamp()-interval '1 day' order by created_at desc limit 1`;
      if (existing.length) return String(existing[0].id);
      const rows =
        await tx`insert into sciscape_private.reports(publication_id,kind,descriptor,reason) values(${id},${kind},${descriptor},${reason}) returning id`;
      if (kind === "mirror_failure") {
        const work =
          "mirror:" + id + ":" + hash(new TextEncoder().encode(descriptor!));
        await tx`insert into sciscape_private.jobs(kind,work_key,input) values('mirror_recheck',${work},${tx.json({ id, descriptor })}) on conflict(work_key) do update set state='pending',next_attempt=clock_timestamp(),completed_at=null where sciscape_private.jobs.state in ('complete','failed')`;
      }
      return String(rows[0].id);
    }) as Promise<string>;
  }
}
