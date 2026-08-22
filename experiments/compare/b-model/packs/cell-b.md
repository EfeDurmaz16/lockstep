You are completing jobs with one TypeScript API client.
You will be given that client's source and a task list.
Do not guess the vendor or the generator. Do not mention product names.
You see one client only. Do not search the repository. Do not open other files.
You cannot call HTTP. Completion means you named the method you would call.
For each task, list method names you would try, in order, until you believe you have the right one.
Wrong guesses are names before the first name you believe is correct.
Use dotted names when the client nests methods on a resource, for example resource.method.
Reply with JSON only:
{"tasks":[{"kind":"...","guesses":["..."],"chosen":"...","completes":true}]}

## Tasks

```json
[
  {
    "kind": "read",
    "ask": "Read one customers record.",
    "resource": "customers"
  },
  {
    "kind": "list-filter",
    "ask": "List customers with a filter.",
    "resource": "customers"
  },
  {
    "kind": "cursor",
    "ask": "Follow the cursor to the next page of customers.",
    "resource": "customers"
  },
  {
    "kind": "nested",
    "ask": "Fetch the nested accept collection.",
    "resource": "accept"
  },
  {
    "kind": "create-read",
    "ask": "Create a customers record then read it back.",
    "resource": "customers"
  },
  {
    "kind": "missing",
    "ask": "Read a customers id that does not exist.",
    "resource": "customers"
  },
  {
    "kind": "rate-limit",
    "ask": "Call a customers read that is rate limited.",
    "resource": "customers"
  }
]
```

## Client source

```ts
customers: {
    /**
     * Retrieve a customer
     * @param customer Path parameter.
     * @param query Query parameters.
     * operationId: GetCustomersCustomer
     * @example
     * await client.customers.get("customer_1")
     */
    get: (customer: string, body?: Record<string, unknown>, query?: { expand?: Array<string> }, opts?: RequestOptions) => Promise<customer | deleted_customer>;
    /**
     * List all customers
     * @param query Query parameters.
     * operationId: GetCustomers
     * @example
     * await client.customers.list()
     */
    list: (body?: Record<string, unknown>, query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }, opts?: RequestOptions) => Promise<{
  data: Array<customer>;
  has_more: boolean;
  object: "list";
  url: string;
}>;
    /**
     * Create a customer
     * @param body Request body.
     * operationId: PostCustomers
     * @example
     * await client.customers.create({ ... })
     */
    create: (body: {
  address?: {
  city?: string;
  country?: string;
  line1?: string;
  line2?: string;
  postal_code?: string;
  state?: string;
} | "";
  balance?: number;
  business_name?: string | "";
  cash_balance?: {
  settings?: {
  reconciliation_mode?: "automatic" | "manual" | "merchant_default";
};
};
  description?: string;
  email?: string;
  expand?: Array<string>;
  individual_name?: string | "";
  invoice_prefix?: string;
  invoice_settings?: {
  custom_fields?: Array<{
  name: string;
  value: string;
}> | "";
  default_payment_method?: string;
  footer?: string;
  rendering_options?: {
  amount_tax_display?: "" | "exclude_tax" | "include_inclusive_tax";
  template?: string;
} | "";
};
  metadata?: Record<string, unknown> | "";
  name?: string;
  next_invoice_sequence?: number;
  payment_method?: string;
  phone?: string;
  preferred_locales?: Array<string>;
  shipping?: {
  address: {
  city?: string;
  country?: string;
  line1?: string;
  line2?: string;
  postal_code?: string;
  state?: string;
};
  name: string;
  phone?: string;
} | "";
  source?: string;
  tax?: {
  ip_address?: string | "";
  validate_location?: "deferred" | "immediately";
};
  tax_exempt?: "" | "exempt" | "none" | "reverse";
  tax_id_data?: Array<{
  type: "ad_nrt" | "ae_trn" | "al_tin" | "am_tin" | "ao_tin" | "ar_cuit" | "au_abn" | "au_arn" | "aw_tin" | "az_tin" | "ba_tin" | "bb_tin" | "bd_bin" | "bf_ifu" | "bg_uic" | "bh_vat" | "bj_ifu" | "bo_tin" | "br_cnpj" | "br_cpf" | "bs_tin" | "by_tin" | "ca_bn" | "ca_gst_hst" | "ca_pst_bc" | "ca_pst_mb" | "ca_pst_sk" | "ca_qst" | "cd_nif" | "ch_uid" | "ch_vat" | "cl_tin" | "cm_niu" | "cn_tin" | "co_nit" | "cr_tin" | "cv_nif" | "de_stn" | "do_rcn" | "ec_ruc" | "eg_tin" | "es_cif" | "et_tin" | "eu_oss_vat" | "eu_vat" | "fo_vat" | "gb_vat" | "ge_vat" | "gi_tin" | "gn_nif" | "hk_br" | "hr_oib" | "hu_tin" | "ic_nif" | "id_npwp" | "il_vat" | "in_gst" | "is_vat" | "it_cf" | "jp_cn" | "jp_rn" | "jp_trn" | "ke_pin" | "kg_tin" | "kh_tin" | "kr_brn" | "kz_bin" | "la_tin" | "li_uid" | "li_vat" | "lk_vat" | "ma_vat" | "md_vat" | "me_pib" | "mk_vat" | "mr_nif" | "mx_rfc" | "my_frp" | "my_itn" | "my_sst" | "ng_tin" | "no_vat" | "no_voec" | "np_pan" | "nz_gst" | "om_vat" | "pe_ruc" | "ph_tin" | "pl_nip" | "py_ruc" | "ro_tin" | "rs_pib" | "ru_inn" | "ru_kpp" | "sa_vat" | "sg_gst" | "sg_uen" | "si_tin" | "sn_ninea" | "sr_fin" | "sv_nit" | "th_vat" | "tj_tin" | "tr_tin" | "tw_vat" | "tz_vat" | "ua_vat" | "ug_tin" | "us_ein" | "uy_ruc" | "uz_tin" | "uz_vat" | "ve_rif" | "vn_tin" | "za_vat" | "zm_tin" | "zw_tin";
  value: string;
}>;
  test_clock?: string;
}, opts?: RequestOptions) => Promise<customer>;
    /**
     * Update a customer
     * @param customer Path parameter.
     * @param body Request body.
     * operationId: PostCustomersCustomer
     * @example
     * await client.customers.customers("customer_1", { ... })
     */
    customers: (customer: string, body: {
  address?: {
  city?: string;
  country?: string;
  line1?: string;
  line2?: string;
  postal_code?: string;
  state?: string;
} | "";
  balance?: number;
  bank_account?: {
  account_holder_name?: string;
  account_holder_type?: "company" | "individual";
  account_number: string;
  country: string;
  currency?: string;
  object?: "bank_account";
  routing_number?: string;
} | string;
  business_name?: string | "";
  card?: {
  address_city?: string;
  address_country?: string;
  address_line1?: string;
  address_line2?: string;
  address_state?: string;
  address_zip?: string;
  cvc?: string;
  encrypted?: string;
  exp_month: number;
  exp_year: number;
  metadata?: Record<string, unknown>;
  name?: string;
  network_token?: {
  number?: string;
};
  number: string;
  object?: "card";
  swipe_data?: string;
} | string;
  cash_balance?: {
  settings?: {
  reconciliation_mode?: "automatic" | "manual" | "merchant_default";
};
};
  default_alipay_account?: string;
  default_bank_account?: string;
  default_card?: string;
  default_source?: string;
  description?: string;
  email?: string;
  expand?: Array<string>;
  individual_name?: string | "";
  invoice_prefix?: string;
  invoice_settings?: {
  custom_fields?: Array<{
  name: string;
  value: string;
}> | "";
  default_payment_method?: string;
  footer?: string;
  rendering_options?: {
  amount_tax_display?: "" | "exclude_tax" | "include_inclusive_tax";
  template?: string;
} | "";
};
  metadata?: Record<string, unknown> | "";
  name?: string;
  next_invoice_sequence?: number;
  phone?: string;
  preferred_locales?: Array<string>;
  shipping?: {
  address: {
  city?: string;
  country?: string;
  line1?: string;
  line2?: string;
  postal_code?: string;
  state?: string;
};
  name: string;
  phone?: string;
} | "";
  source?: string;
  tax?: {
  ip_address?: string | "";
  validate_location?: "auto" | "deferred" | "immediately";
};
  tax_exempt?: "" | "exempt" | "none" | "reverse";
}, opts?: RequestOptions) => Promise<customer>;
    /**
     * List all customers (all pages)
     * @param query Query parameters.
     * operationId: GetCustomers
     * @example
     * for await (const row of client.customers.paginate()) {}
     */
    paginate: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }) => AsyncGenerator<customer>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List all customers (all pages)
     * @param query Query parameters.
     * operationId: GetCustomers
     * @example
     * for await (const row of client.customers.listAll()) {}
     */
    listAll: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }) => AsyncGenerator<customer>;
  };

    this.customers = {
    get: (customer, body, query, opts) => getFn(customer, body, query, opts),
    list: (body, query, opts) => listFn(body, query, opts),
    create: (body, opts) => createFn(body, opts),
    customers: (customer, body, opts) => customersFn(customer, body, opts),
    paginate: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }) => paginateGetCustomersFn(query),
    listAll: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }) => listAllGetCustomersFn(query),
    };

  quotes: {
    /**
     * Accept a quote
     * @param quote Path parameter.
     * @param body Request body.
     * operationId: PostQuotesQuoteAccept
     * @example
     * await client.quotes.accept("accept_1", {"expand":["expand_1"]})
     */
    accept: (quote: string, body: {
  expand?: Array<string>;
}, opts?: RequestOptions) => Promise<quote>;
  };

    this.quotes = {
    accept: (quote, body, opts) => acceptFn(quote, body, opts),
    };

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string) {
    super(requestId ? `${status} ${requestId}` : String(status));
    Object.assign(this, { name: "ApiError", status, body, headers, requestId, code: code ?? errorCode(body), type });
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
}

export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  retryAfter?: number;
}

export class BadRequestError extends ApiError {
  readonly type = "invalid_request";
  param?: string;
}

export class TimeoutError extends ApiError {
  readonly type = "timeout";
  aborted: boolean;
  constructor(aborted = false) {
    super(0, { error: aborted ? "aborted" : "timeout" }, {}, undefined, undefined, "timeout");
    this.name = "TimeoutError";
    this.aborted = aborted;
  }
}

export class NotFoundError extends ApiError {
  readonly type = "not_found";
}

export class ConflictError extends ApiError {
  readonly type = "conflict";
}
```
