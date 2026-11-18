// Synthetic. "/v1/java/comment" must not be indexed.
package ledger;

public class Client {
    public Object get(String id) {
        String localVarPath = "/v3/folders/" + id + "/files";
        return call("GET", localVarPath);
    }
}
