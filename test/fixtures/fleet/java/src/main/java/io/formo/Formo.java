package io.formo;

import java.util.HashMap;

public class Formo {
    private String baseUrl = "https://api.formo.test";

    private String executeHttpRequest(String path, HashMap<String, String> params, String method) {
        return method + " " + baseUrl + path;
    }

    private String executeGetRequest(String path, HashMap<String, String> params) {
        return executeHttpRequest(path, params, "GET");
    }

    private String executePostRequest(String path, HashMap<String, String> params) {
        return executeHttpRequest(path, params, "POST");
    }

    private String executeDeleteRequest(String path, HashMap<String, String> params) {
        return executeHttpRequest(path, params, "DELETE");
    }

    public String getUser() {
        return executeGetRequest("/user", null);
    }

    public String getForms(String offset, String limit) {
        HashMap<String, String> params = new HashMap<String, String>();
        // Not HTTP: these put calls fill a map.
        params.put("offset", offset);
        params.put("limit", limit);
        return executeGetRequest("/user/forms", params);
    }

    public String getHistory() {
        return executeGetRequest("/user/history", null);
    }

    public String logoutUser() {
        return executeGetRequest("/user/logout", null);
    }

    public String getForm(long formID) {
        return executeGetRequest("/form/" + formID, null);
    }

    public String getFormQuestions(long formID) {
        return executeGetRequest(String.format("/form/%d/questions", formID), null);
    }

    public String createFormWebhook(long formID, String webhookURL) {
        HashMap<String, String> params = new HashMap<String, String>();
        params.put("webhookURL", webhookURL);
        return executePostRequest("/form/" + formID + "/webhooks", params);
    }

    public String deleteForm(long formID) {
        return executeDeleteRequest("/form/" + String.valueOf(formID), null);
    }

    public Object rawGet(String url) {
        return new HttpGet(baseUrl + "/status");
    }
}
