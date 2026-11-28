import PDFDocument from "pdfkit";
import type { PaperContext, VerifiedPaper } from "./index.js";

function xml(value: string): string {
	return value
		.replace(
			/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,
			"",
		)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\r/g, "&#13;");
}

function bag(tag: string, values: readonly string[] = []): string {
	return values.length
		? `<${tag}><rdf:Bag>${values.map((v) => `<rdf:li>${xml(v)}</rdf:li>`).join("")}</rdf:Bag></${tag}>`
		: "";
}

// PDFKit 0.21 calls this hook when finalizing XMP. We supply the complete
// packet contents so its required internal file-ID seed never becomes a public date.
export class PaperPDF extends PDFDocument {
	_addInfo() {}
}

export function embedMetadata(
	doc: PaperPDF,
	paper: VerifiedPaper,
	url: string,
	context?: PaperContext,
) {
	delete doc.info.CreationDate;
	const { title, abstract, keywords, citations } = paper.metadata;
	const id = "sci:sha256:" + paper.manifest.digest;
	const publisherNames = [
		...new Set(
			(context?.accounts ?? [])
				.map((a) => a.name?.trim())
				.filter((name): name is string => Boolean(name)),
		),
	];
	// Several accounts can represent the same signer; conflicting aliases are not a coauthor list.
	const authors =
		context?.authors === undefined
			? publisherNames.length === 1
				? publisherNames
				: undefined
			: context.authors;
	if (
		authors !== undefined &&
		(!Array.isArray(authors) ||
			authors.some((name) => typeof name !== "string" || !name.trim()))
	)
		throw new Error(
			"Expected an ordered array of nonblank author names in PDF context",
		);
	if (authors?.length) doc.info.Author = authors.join("; ");
	const publicationDate = context?.publicationDate;
	if (
		publicationDate !== undefined &&
		(typeof publicationDate !== "string" ||
			!/^\d{4}-\d{2}-\d{2}$/.test(publicationDate) ||
			!Number.isFinite(Date.parse(publicationDate)) ||
			new Date(publicationDate).toISOString().slice(0, 10) !== publicationDate)
	)
		throw new Error(
			"Expected a valid YYYY-MM-DD publication date in PDF context",
		);
	const issued = publicationDate ?? context?.provenAt;
	doc.appendXML(`<rdf:Description rdf:about=""
		xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"
		xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
		<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(title)}</rdf:li></rdf:Alt></dc:title>
		<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xml(abstract)}</rdf:li></rdf:Alt></dc:description>
		<dc:identifier>${xml(id)}</dc:identifier><dc:source>${xml(url)}</dc:source>
		<dc:format>application/pdf</dc:format>
		${authors?.length ? `<dc:creator><rdf:Seq>${authors.map((name) => `<rdf:li>${xml(name)}</rdf:li>`).join("")}</rdf:Seq></dc:creator>` : ""}${issued ? `<dc:date><rdf:Seq><rdf:li>${issued}</rdf:li></rdf:Seq></dc:date><dcterms:issued xmlns:dcterms="http://purl.org/dc/terms/">${issued}</dcterms:issued>` : ""}
		${bag("dc:subject", keywords)}${bag(
			"dc:relation",
			citations?.map((c) => c.target),
		)}
		${doc.info.Keywords ? `<pdf:Keywords>${xml(doc.info.Keywords)}</pdf:Keywords>` : ""}
		<xmp:CreatorTool>${xml(doc.info.Creator!)}</xmp:CreatorTool><pdf:Producer>${xml(doc.info.Producer!)}</pdf:Producer>
	</rdf:Description>`);
	function attach(name: string, type: string, bytes?: Uint8Array) {
		if (bytes) doc.file(new Uint8Array(bytes).buffer, { name, type });
	}
	attach("sci.json", "application/json", paper.files.get("sci.json"));
	attach("manifest.json", "application/json", paper.manifest.bytes);
	attach("manifest.json.sig", "application/octet-stream", paper.signature);
	attach("LICENSE", "text/plain", paper.files.get("LICENSE"));
	if (context) {
		const { digest, signerKey, accounts, revoked, provenAt, citationTitles } =
			context;
		const snapshot = {
			digest,
			signerKey,
			accounts: accounts?.map((account) => ({
				name: account.name,
				...("domain" in account
					? { domain: account.domain }
					: { type: account.type, id: account.id }),
				status: account.status,
			})),
			revoked,
			provenAt,
			authors: context.authors,
			publicationDate,
			bibliographicSources: {
				authors: authors?.length
					? context.authors
						? "authors"
						: "accounts.name"
					: undefined,
				publicationDate: issued
					? publicationDate
						? "publicationDate"
						: "provenAt"
					: undefined,
			},
			citationTitles,
		};
		attach(
			"sciscape-context.json",
			"application/json",
			new TextEncoder().encode(JSON.stringify(snapshot)),
		);
	}
}
