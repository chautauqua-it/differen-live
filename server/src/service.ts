// Logica del servizio minimo: apertura di un link e scaricamento del PDF
// marchiato, indipendenti dal trasporto (HTTP o altro). Combinano verifica
// firma + stato di revoca + scrittura nel registro append-only.

import { verifySignedLink, type LinkPayload } from './links.ts';
import type { RevocationStore } from './store.ts';
import type { AccessLog, AccessLogEntry } from './accessLog.ts';
import type { PresentationSource } from './presentationContent.ts';
import { loadParsedPresentation } from './presentationContent.ts';
import { generateCopyMark, renderMarkedPdf } from './pdf.ts';

export interface OpenLinkResult {
  status: 200 | 403 | 404 | 410;
  body: { ok: boolean; message: string; presentationId?: string; recipientId?: string };
}

export interface OpenLinkDeps {
  secret: string;
  store: RevocationStore;
  log: AccessLog;
}

type ResolvedLink =
  | { ok: true; payload: LinkPayload }
  | { ok: false; status: 403 | 404; reason: 'malformed' | 'bad-signature' | 'expired' }
  | { ok: false; status: 410; payload: LinkPayload };

/**
 * Verifica firma, scadenza e revoca di un token — senza scrivere nel
 * registro: ogni chiamante (vista o PDF) logga con il proprio `type`.
 */
function resolveLink(token: string, deps: OpenLinkDeps): ResolvedLink {
  const verified = verifySignedLink(deps.secret, token);
  if (!verified.ok) {
    const status = verified.reason === 'expired' ? 404 : 403;
    return { ok: false, status, reason: verified.reason };
  }

  const { presentationId, recipientId } = verified.payload;
  if (deps.store.isRevoked(presentationId, recipientId)) {
    return { ok: false, status: 410, payload: verified.payload };
  }

  return { ok: true, payload: verified.payload };
}

/**
 * Apre un link firmato:
 * - firma non valida o token malformato -> 403, registrato come "denied".
 * - scaduto -> 404 (il link smette di esistere), registrato come "denied".
 * - revocato -> 410 Gone, registrato come "revoked".
 * - altrimenti -> 200, registrato come "opened".
 */
export function openLink(token: string, deps: OpenLinkDeps): OpenLinkResult {
  const resolved = resolveLink(token, deps);

  if (!resolved.ok) {
    if (resolved.status === 410) {
      const { presentationId, recipientId } = resolved.payload;
      deps.log.append({ type: 'view', presentationId, recipientId, result: 'revoked' });
      return {
        status: 410,
        body: { ok: false, message: 'questo link è stato revocato', presentationId, recipientId },
      };
    }
    deps.log.append({
      type: 'view',
      presentationId: 'unknown',
      recipientId: 'unknown',
      result: 'denied',
      reason: resolved.reason,
    });
    return { status: resolved.status, body: { ok: false, message: `link non valido (${resolved.reason})` } };
  }

  const { presentationId, recipientId } = resolved.payload;
  deps.log.append({ type: 'view', presentationId, recipientId, result: 'opened' });
  return {
    status: 200,
    body: { ok: true, message: 'apertura concessa', presentationId, recipientId },
  };
}

/** Presentazione di un link ancora valido, senza scrivere nel registro: per i file che la pagina già aperta richiede. */
export function presentazioneDelLink(token: string, deps: OpenLinkDeps): string | undefined {
  const resolved = resolveLink(token, deps);
  return resolved.ok ? resolved.payload.presentationId : undefined;
}

/**
 * Presentazione E destinatario di un link ancora valido (firma, scadenza,
 * revoca), senza scrivere nel registro degli accessi: per «la presentazione
 * che continua da sola», dove il link resta l'unica autorizzazione del
 * destinatario anche per fare o rileggere le domande (non solo per la
 * prima apertura). Isolamento fra destinatari: ogni chiamata usa SEMPRE
 * questo `recipientId`, mai uno scelto dal chiamante.
 */
export function destinatarioDelLink(token: string, deps: OpenLinkDeps): { presentationId: string; recipientId: string } | undefined {
  const resolved = resolveLink(token, deps);
  return resolved.ok ? { presentationId: resolved.payload.presentationId, recipientId: resolved.payload.recipientId } : undefined;
}

export function revokeLink(
  presentationId: string,
  recipientId: string,
  store: RevocationStore,
): void {
  store.revoke(presentationId, recipientId);
}

export interface DownloadPdfDeps extends OpenLinkDeps {
  presentations: PresentationSource;
}

export type DownloadPdfResult =
  | { status: 200; pdf: Buffer; fileName: string; copyCode: string }
  | { status: 403 | 404 | 410; body: { ok: false; message: string } };

/**
 * Scarica il PDF marchiato per il destinatario di un link firmato: stessa
 * verifica/revoca della vista (`openLink`), ma registrata con
 * `type: 'pdf'` e, se concessa, con il codice copia del marchio. Dopo la
 * revoca risponde 410, come la vista.
 */
export function downloadMarkedPdf(token: string, deps: DownloadPdfDeps): DownloadPdfResult {
  const resolved = resolveLink(token, deps);

  if (!resolved.ok) {
    if (resolved.status === 410) {
      const { presentationId, recipientId } = resolved.payload;
      deps.log.append({ type: 'pdf', presentationId, recipientId, result: 'revoked' });
      return { status: 410, body: { ok: false, message: 'questo link è stato revocato' } };
    }
    deps.log.append({
      type: 'pdf',
      presentationId: 'unknown',
      recipientId: 'unknown',
      result: 'denied',
      reason: resolved.reason,
    });
    return { status: resolved.status, body: { ok: false, message: `link non valido (${resolved.reason})` } };
  }

  const { presentationId, recipientId, recipientName } = resolved.payload;
  const parsed = loadParsedPresentation(deps.presentations, presentationId);
  if (!parsed) {
    deps.log.append({ type: 'pdf', presentationId, recipientId, result: 'denied', reason: 'presentazione sconosciuta' });
    return { status: 404, body: { ok: false, message: 'presentazione sconosciuta' } };
  }

  const mark = generateCopyMark();
  const pdf = renderMarkedPdf({
    presentation: parsed,
    recipientLabel: recipientName ?? recipientId,
    downloadedAt: new Date(),
    mark,
  });

  deps.log.append({ type: 'pdf', presentationId, recipientId, result: 'opened', copyCode: mark.fullCode });

  return { status: 200, pdf, fileName: `presentazione-${mark.shortCode}.pdf`, copyCode: mark.fullCode };
}

export interface CopyCodeLookupResult {
  recipientId: string;
  presentationId: string;
  at: string;
}

/**
 * Risale al destinatario e all'ora di scaricamento dato un codice copia
 * (completo o il solo prefisso breve mostrato nel marchio visibile).
 * Se più scaricamenti combaciano (solo possibile col prefisso breve)
 * restituisce il più recente.
 */
export function lookupCopyCode(code: string, log: AccessLog): CopyCodeLookupResult | undefined {
  const trimmed = code.trim();
  if (trimmed.length === 0) return undefined;

  const matches = log
    .readAll()
    .filter(
      (entry): entry is AccessLogEntry & { copyCode: string } =>
        entry.type === 'pdf' && entry.result === 'opened' && typeof entry.copyCode === 'string',
    )
    .filter((entry) => entry.copyCode === trimmed || entry.copyCode.startsWith(trimmed.toLowerCase()));

  if (matches.length === 0) return undefined;

  matches.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const best = matches[0];
  return { recipientId: best.recipientId, presentationId: best.presentationId, at: best.at };
}
