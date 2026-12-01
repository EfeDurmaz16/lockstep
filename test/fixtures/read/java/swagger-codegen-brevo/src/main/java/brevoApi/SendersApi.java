// Copied from getbrevo/brevo-java@0ba8f4867fe5a8fca4f599049bafc486ae6c237d, src/main/java/brevoApi/SendersApi.java
// lines 183-207 and 220-222 (the progress-listener block cut); the package, import, class line and
// apiClient field are written here to make the excerpt a class. MIT License, Copyright (c) 2025 Brevo.
package brevoApi;

import brevo.*;

public class SendersApi {
    private ApiClient apiClient;

    public Call deleteSenderCall(Long senderId, final ProgressResponseBody.ProgressListener progressListener, final ProgressRequestBody.ProgressRequestListener progressRequestListener) throws ApiException {
        Object localVarPostBody = null;

        // create path and map variables
        String localVarPath = "/senders/{senderId}"
            .replaceAll("\\{" + "senderId" + "\\}", apiClient.escapeString(senderId.toString()));

        List<Pair> localVarQueryParams = new ArrayList<Pair>();
        List<Pair> localVarCollectionQueryParams = new ArrayList<Pair>();

        Map<String, String> localVarHeaderParams = new HashMap<String, String>();

        Map<String, Object> localVarFormParams = new HashMap<String, Object>();

        final String[] localVarAccepts = {
            "application/json"
        };
        final String localVarAccept = apiClient.selectHeaderAccept(localVarAccepts);
        if (localVarAccept != null) localVarHeaderParams.put("Accept", localVarAccept);

        final String[] localVarContentTypes = {
            "application/json"
        };
        final String localVarContentType = apiClient.selectHeaderContentType(localVarContentTypes);
        localVarHeaderParams.put("Content-Type", localVarContentType);

        String[] localVarAuthNames = new String[] { "api-key", "partner-key" };
        return apiClient.buildCall(localVarPath, "DELETE", localVarQueryParams, localVarCollectionQueryParams, localVarPostBody, localVarHeaderParams, localVarFormParams, localVarAuthNames, progressRequestListener);
}
