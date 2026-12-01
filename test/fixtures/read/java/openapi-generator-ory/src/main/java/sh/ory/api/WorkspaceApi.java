// Copied from ory/client-java@cc2c7eb7bafadaf20b20c9d8831c065454451399, src/main/java/sh/ory/api/WorkspaceApi.java
// lines 17, 234-252 and 275-278 (the header blocks cut); the package, class line and fields are written
// here to make the excerpt a class. Apache License 2.0.
package sh.ory.api;

import sh.ory.ApiClient;

public class WorkspaceApi {
    private ApiClient localVarApiClient;
    private int localHostIndex;
    private String localCustomBaseUrl;

    public okhttp3.Call createWorkspaceApiKeyCall(String workspace, CreateWorkspaceApiKeyBody createWorkspaceApiKeyBody, final ApiCallback _callback) throws ApiException {
        String basePath = null;
        // Operation Servers
        String[] localBasePaths = new String[] { "https://api.console.ory.sh" };

        // Determine Base Path to Use
        if (localCustomBaseUrl != null){
            basePath = localCustomBaseUrl;
        } else if ( localBasePaths.length > 0 ) {
            basePath = localBasePaths[localHostIndex];
        } else {
            basePath = null;
        }

        Object localVarPostBody = createWorkspaceApiKeyBody;

        // create path and map variables
        String localVarPath = "/workspaces/{workspace}/tokens"
            .replace("{" + "workspace" + "}", localVarApiClient.escapeString(workspace.toString()));

        String[] localVarAuthNames = new String[] { "oryWorkspaceApiKey" };
        return localVarApiClient.buildCall(basePath, localVarPath, "POST", localVarQueryParams, localVarCollectionQueryParams, localVarPostBody, localVarHeaderParams, localVarCookieParams, localVarFormParams, localVarAuthNames, _callback);
    }
}
