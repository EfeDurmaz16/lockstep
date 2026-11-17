// Trimmed from resend 6.38.1 dist/index.mjs (MIT): the three path shapes the route reader missed.
function buildPaginationUrl(base, options) {
	const queryString = buildPaginationQuery(options);
	return queryString ? `${base}?${queryString}` : base;
}
function buildPaginationQuery(options) {
	const searchParams = new URLSearchParams();
	if (options.limit !== void 0) searchParams.set("limit", options.limit.toString());
	return searchParams.toString();
}
function buildInboxPath(selector) {
	const idOrEmail = selector?.inboxId ?? selector?.emailAddress;
	return idOrEmail ? `/inboxes/${encodeURIComponent(idOrEmail)}` : void 0;
}
function buildInboxCursorUrl(base, options = {}) {
	const searchParams = new URLSearchParams();
	for (const [key, value] of Object.entries(options)) searchParams.set(key, String(value));
	const queryString = searchParams.toString();
	return queryString ? `${base}?${queryString}` : base;
}
var ApiKeys = class {
	constructor(resend) {
		this.resend = resend;
	}
	async list(options = {}, requestOptions = {}) {
		const url = buildPaginationUrl("/api-keys", options);
		return await this.resend.get(url, requestOptions);
	}
};
var Contacts = class {
	constructor(resend) {
		this.resend = resend;
	}
	async list(options = {}, requestOptions = {}) {
		const segmentId = options.segmentId ?? options.audienceId;
		if (!segmentId) {
			const url = buildPaginationUrl("/contacts", options);
			return await this.resend.get(url, requestOptions);
		}
		const url = buildPaginationUrl(`/segments/${segmentId}/contacts`, options);
		return await this.resend.get(url, requestOptions);
	}
};
var InboxDrafts = class {
	constructor(resend) {
		this.resend = resend;
	}
	async list(options, requestOptions = {}) {
		const inboxPath = buildInboxPath(options);
		if (!inboxPath) return { data: null, error: { message: "missing" }, headers: null };
		const { limit, after, before } = options;
		const url = buildInboxCursorUrl(`${inboxPath}/drafts`, { limit, after, before });
		return this.resend.get(url, requestOptions);
	}
	async get(options, requestOptions = {}) {
		const inboxPath = buildInboxPath(options);
		if (!inboxPath) return { data: null, error: { message: "missing" }, headers: null };
		return this.resend.get(`${inboxPath}/drafts/${encodeURIComponent(options.draftId)}`, requestOptions);
	}
};
export { ApiKeys, Contacts, InboxDrafts };
