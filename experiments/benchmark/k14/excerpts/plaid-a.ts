export interface AAMVAAnalysis {
    /**
     * The overall outcome of checking the associated hit against the issuing state database.
     * @type {boolean}
     * @memberof AAMVAAnalysis
     */
    is_verified: boolean;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    id_number: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    id_issue_date: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    id_expiration_date: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVADetailedMatchResult}
     * @memberof AAMVAAnalysis
     */
    street: AAMVADetailedMatchResult;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    city: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVADetailedMatchResult}
