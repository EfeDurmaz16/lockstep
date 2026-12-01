// Copied from ory/client-java@cc2c7eb7bafadaf20b20c9d8831c065454451399, src/main/java/sh/ory/ApiClient.java
// lines 14, 31, 35 and 985-991; the class line is written here to make the excerpt a class. Apache License 2.0.
package sh.ory;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;

public class ApiClient {
    public String escapeString(String str) {
        try {
            return URLEncoder.encode(str, "utf8").replaceAll("\\+", "%20");
        } catch (UnsupportedEncodingException e) {
            return str;
        }
    }
}
