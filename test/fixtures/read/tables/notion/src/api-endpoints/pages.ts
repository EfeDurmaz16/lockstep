// @ts-nocheck: a table-reader fixture, read as text and never compiled.
// Snippet of makenotion/notion-sdk-js src/api-endpoints/pages.ts at 40f499c34a43fe8f964c1c6b3f3c16738bd647c0
// (MIT, Copyright 2021 Notion Labs, Inc.): lines 469-489, 511-518, 617-624, 647-655 and 683-691.
export const createPage = {
  method: "post",
  pathParams: [],
  queryParams: ["filter_properties"],
  bodyParams: [
    "parent",
    "properties",
    "icon",
    "cover",
    "content",
    "children",
    "markdown",
    "allow_async",
    "markdown_version",
    "template",
    "position",
    "notifications",
  ],

  path: (): string => `pages`,
} as const
export const getPage = {
  method: "get",
  pathParams: ["page_id"],
  queryParams: ["filter_properties"],
  bodyParams: [],

  path: (p: GetPagePathParameters): string => `pages/${p.page_id}`,
} as const
export const movePage = {
  method: "post",
  pathParams: ["page_id"],
  queryParams: [],
  bodyParams: ["parent"],

  path: (p: MovePagePathParameters): string => `pages/${p.page_id}/move`,
} as const
export const getPageProperty = {
  method: "get",
  pathParams: ["page_id", "property_id"],
  queryParams: ["start_cursor", "page_size"],
  bodyParams: [],

  path: (p: GetPagePropertyPathParameters): string =>
    `pages/${p.page_id}/properties/${p.property_id}`,
} as const
export const getPageMarkdown = {
  method: "get",
  pathParams: ["page_id"],
  queryParams: ["include_transcript", "markdown_version"],
  bodyParams: [],

  path: (p: GetPageMarkdownPathParameters): string =>
    `pages/${p.page_id}/markdown`,
} as const
