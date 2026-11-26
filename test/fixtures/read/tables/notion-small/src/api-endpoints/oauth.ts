// Snippet of makenotion/notion-sdk-js src/api-endpoints/oauth.ts at 40f499c34a43fe8f964c1c6b3f3c16738bd647c0 (MIT,
// Copyright 2021 Notion Labs, Inc.): the three endpoint descriptors (lines 47-66, 71-78, 94-101), types left out.
export const oauthToken = {
  method: "post",
  pathParams: [],
  queryParams: [],
  bodyParams: [
    "grant_type",
    "code",
    "redirect_uri",
    "external_account",
    "refresh_token",
  ],

  path: (): string => `oauth/token`,
} as const
export const oauthRevoke = {
  method: "post",
  pathParams: [],
  queryParams: [],
  bodyParams: ["token"],

  path: (): string => `oauth/revoke`,
} as const
export const oauthIntrospect = {
  method: "post",
  pathParams: [],
  queryParams: [],
  bodyParams: ["token"],

  path: (): string => `oauth/introspect`,
} as const
