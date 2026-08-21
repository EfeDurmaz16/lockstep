export declare namespace Client {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class Client {
    protected readonly _options: NormalizedClientOptionsWithAuth<Client.Options>;
    protected _oAuth: OAuthClient | undefined;
    protected _v1Transactions: V1TransactionsClient | undefined;
    protected _applePay: ApplePayClient | undefined;
    protected _bankAccounts: BankAccountsClient | undefined;
    protected _bookings: BookingsClient | undefined;
    protected _cards: CardsClient | undefined;
    protected _catalog: CatalogClient | undefined;
    protected _channels: ChannelsClient | undefined;
    protected _customers: CustomersClient | undefined;
    protected _devices: DevicesClient | undefined;
    protected _disputes: DisputesClient | undefined;
    protected _employees: EmployeesClient | undefined;
    protected _events: EventsClient | undefined;
    protected _giftCards: GiftCardsClient | undefined;
    protected _inventory: InventoryClient | undefined;
    protected _invoices: InvoicesClient | undefined;
    protected _labor: LaborClient | undefined;
    protected _locations: LocationsClient | undefined;
    protected _loyalty: LoyaltyClient | undefined;
    protected _merchants: MerchantsClient | undefined;
    protected _checkout: CheckoutClient | undefined;
    protected _orders: OrdersClient | undefined;
    protected _payments: PaymentsClient | undefined;
    protected _payouts: PayoutsClient | undefined;
    protected _refunds: RefundsClient | undefined;
    protected _sites: SitesClient | undefined;
    protected _snippets: SnippetsClient | undefined;
    protected _subscriptions: SubscriptionsClient | undefined;
    protected _teamMembers: TeamMembersClient | undefined;
    protected _team: TeamClient | undefined;
    protected _terminal: TerminalClient | undefined;
    protected _transferOrders: TransferOrdersClient | undefined;
    protected _vendors: VendorsClient | undefined;
    protected _reporting: ReportingClient | undefined;
    protected _cashDrawers: CashDrawersClient | undefined;
    protected _webhooks: WebhooksClient | undefined;
    constructor(options?: Client.Options);
    get oAuth(): OAuthClient;

export declare namespace CustomersClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class CustomersClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<CustomersClient.Options>;
    protected _customAttributeDefinitions: CustomAttributeDefinitionsClient | undefined;
    protected _groups: GroupsClient | undefined;
    protected _segments: SegmentsClient | undefined;
    protected _cards: CardsClient | undefined;
    protected _customAttributes: CustomAttributesClient | undefined;
    constructor(options?: CustomersClient.Options);
    get customAttributeDefinitions(): CustomAttributeDefinitionsClient;
    get groups(): GroupsClient;
    get segments(): SegmentsClient;
    get cards(): CardsClient;
    get customAttributes(): CustomAttributesClient;
    /**
     * Lists customer profiles associated with a Vendor account.
     *
     * Under normal operating conditions, newly created or updated customer profiles become available
     * for the listing operation in well under 30 seconds. Occasionally, propagation of the new or updated
     * profiles can take closer to one minute or longer, especially during network incidents and outages.
     *
     * @param {Vendor.ListCustomersRequest} request
     * @param {CustomersClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @example
     *     await client.customers.list({
     *         cursor: "cursor",
     *         limit: 1,
     *         sortField: "DEFAULT",
     *         sortOrder: "DESC",
     *         count: true
     *     })
     */
    list(request?: Vendor.ListCustomersRequest, requestOptions?: CustomersClient.RequestOptions): Promise<core.Page<Vendor.Customer, Vendor.ListCustomersResponse>>;
    /**
     * Creates a new customer for a business.
     *
     * You must provide at least one of the following values in your request to this
     * endpoint:
     *
     * - `given_name`
