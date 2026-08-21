export class AccountSettings extends Client {
    constructor(options: any);
    jsonAPINames: string[];
    /**
     * Retrieves the account settings.
     * @returns {Promise<{response: object, result: object}>} A promise that resolves to the account settings.
     * {@link https://api.example.com | See the Vendor API documentation for more details}.
     * @example
     * const settings = await client.accountsettings.show();
     */
    show(): Promise<{
        response: object;
        result: object;
    }>;
    /**
     * Updates the account settings.
     * @param {object} settings - The settings to update.
     * @returns {Promise<{response: object, result: object}>} A promise that resolves to the updated account settings.
     * {@link https://api.example.com | See the Vendor API documentation for more details}.
     * @example
     * const settings = await client.accountsettings.update({ "settings": { "active_features": { "customer_satisfaction": false }}});
     */
    update(settings: object): Promise<{
        response: object;
        result: object;
    }>;
}
import { Client } from "../client";
