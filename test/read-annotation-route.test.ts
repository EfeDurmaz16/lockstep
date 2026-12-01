// The annotation-route table rule (design 3.2, landing B): a client declared as an interface whose body-less
// methods carry verb and path in annotations. Retrofit, Feign, JudoNetworking (GetResponse's Android kit) and
// Refit are read; server routing annotations (Spring, JAX-RS, ASP.NET) are routes the source answers and
// never a request fact.
import { describe, expect, it } from "vitest";
import type { RequestFact } from "../src/read/model.js";
import { readSnippet, readSnippetModel } from "./helpers/read.js";

const rows = (facts: readonly RequestFact[]): string[] =>
  facts
    .filter((fact) => fact.via.some((step) => step.rule.startsWith("annotation-route")))
    .map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} ${fact.provenance.verb}/${fact.provenance.path} ${fact.via.map((step) => step.rule).join(",")}`)
    .sort();

describe("annotation-route", () => {
  it("reads Retrofit @GET, @POST and @HTTP on a body-less interface method", async () => {
    // Shape of TrueLayer/truelayer-java@d4173ee2 src/main/java/com/truelayer/java/payments/IPaymentsApi.java (MIT).
    const facts = await readSnippet("java", {
      "IPaymentsApi.java": [
        "package com.truelayer.java.payments;",
        "import retrofit2.http.*;",
        "public interface IPaymentsApi {",
        '  @POST("/payments")',
        "  CompletableFuture<ApiResponse<CreatePaymentResponse>> createPayment(@HeaderMap Map<String, String> headers, @Body CreatePaymentRequest request);",
        '  @GET("/payments/{id}")',
        '  CompletableFuture<ApiResponse<PaymentDetail>> getPayment(@Path("id") String paymentId);',
        '  @HTTP(method = "DELETE", path = "payments/{id}/actions/cancel", hasBody = true)',
        '  CompletableFuture<ApiResponse<Void>> cancel(@Path("id") String paymentId);',
        "}",
        "",
      ].join("\n"),
    });
    expect(rows(facts)).toEqual([
      "DELETE /payments/{id}/actions/cancel IPaymentsApi.cancel literal/literal annotation-route:retrofit",
      "GET /payments/{id} IPaymentsApi.getPayment literal/literal annotation-route:retrofit",
      "POST /payments IPaymentsApi.createPayment literal/literal annotation-route:retrofit",
    ]);
  });

  it("reads a Feign @RequestLine and keeps its query out of the path", async () => {
    const facts = await readSnippet("java", {
      "GitHub.java": [
        "import feign.Param;",
        "import feign.RequestLine;",
        "interface GitHub {",
        '  @RequestLine("GET /repos/{owner}/{repo}/contributors?per_page={n}")',
        '  List<Contributor> contributors(@Param("owner") String owner, @Param("repo") String repo, @Param("n") int n);',
        '  @RequestLine("POST /repos/{owner}/{repo}/issues")',
        "  void createIssue(Issue issue, @Param(\"owner\") String owner, @Param(\"repo\") String repo);",
        "}",
        "",
      ].join("\n"),
    });
    expect(rows(facts)).toEqual([
      "GET /repos/{owner}/{repo}/contributors GitHub.contributors literal/literal annotation-route:feign",
      "POST /repos/{owner}/{repo}/issues GitHub.createIssue literal/literal annotation-route:feign",
    ]);
  });

  it("reads JudoNetworking @Rest with @HttpMethod, a body parameter as POST and GET otherwise", async () => {
    // GetResponse/Android-Developer-Kit@4f1fd81b sdk/src/main/java/com/getresponse/sdk/GetResponseApi.java lines 1-33 (MIT).
    const facts = await readSnippet("java", {
      "GetResponseApi.java": [
        "package com.getresponse.sdk;",
        "import com.github.kubatatami.judonetworking.AsyncResult;",
        "import com.github.kubatatami.judonetworking.annotations.RequestMethod;",
        "import com.github.kubatatami.judonetworking.controllers.json.simple.JsonSimpleRestController;",
        "import com.github.kubatatami.judonetworking.controllers.raw.RawRestController;",
        "import com.github.kubatatami.judonetworking.transports.HttpTransportLayer;",
        "public interface GetResponseApi {",
        '    @RawRestController.Rest("contacts")',
        "    @JsonSimpleRestController.JsonPost(singleFlat = true)",
        "    @RequestMethod",
        "    AsyncResult addContact(@RawRestController.Post Contact contact, Callback<Void> callback);",
        '    @RawRestController.Rest("campaigns?query[name]={0}")',
        "    @RequestMethod",
        "    AsyncResult getCampaign(String campaignName, Callback<List<Campaign>> callback);",
        '    @RawRestController.Rest("contacts/{0}")',
        '    @HttpTransportLayer.HttpMethod("DELETE")',
        "    @RequestMethod",
        "    AsyncResult deleteContact(String contactId, Callback<Void> callback);",
        "}",
        "",
      ].join("\n"),
    });
    expect(rows(facts)).toEqual([
      "DELETE /contacts/{0} GetResponseApi.deleteContact literal/literal annotation-route:judonetworking",
      "GET /campaigns GetResponseApi.getCampaign constant/literal annotation-route:judonetworking",
      "POST /contacts GetResponseApi.addContact constant/literal annotation-route:judonetworking",
    ]);
  });

  it("reads Refit attributes on a C# interface", async () => {
    const facts = await readSnippet("csharp", {
      "IUsers.cs": [
        "using Refit;",
        "namespace Acme {",
        "  public interface IUsers {",
        '    [Get("/users/{id}")]',
        "    Task<User> GetUser(string id);",
        '    [Post("/users")]',
        "    Task<User> CreateUser([Body] User user);",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(rows(facts)).toEqual(["GET /users/{id} IUsers.GetUser literal/literal annotation-route:refit", "POST /users IUsers.CreateUser literal/literal annotation-route:refit"]);
  });

  it("reads nothing from server routing annotations: Spring, JAX-RS and an ASP.NET controller", async () => {
    const spring = await readSnippetModel("java", {
      "UserController.java": [
        "import org.springframework.web.bind.annotation.*;",
        "@RestController",
        "public class UserController {",
        '  @GetMapping("/users/{id}")',
        "  public User get(@PathVariable String id) { return repo.find(id); }",
        "}",
        "",
      ].join("\n"),
      "Resource.java": [
        "import javax.ws.rs.GET;",
        "import javax.ws.rs.Path;",
        '@Path("/things")',
        "public interface Resource {",
        "  @GET",
        '  @Path("{id}")',
        "  Thing get(String id);",
        "}",
        "",
      ].join("\n"),
    });
    expect(rows(spring.requests)).toEqual([]);
    const aspnet = await readSnippetModel("csharp", {
      "UsersController.cs": [
        "using Microsoft.AspNetCore.Mvc;",
        '[Route("api/users")]',
        "public class UsersController : ControllerBase {",
        '  [HttpGet("{id}")]',
        "  public IActionResult Get(string id) { return Ok(id); }",
        "}",
        "",
      ].join("\n"),
    });
    expect(rows(aspnet.requests)).toEqual([]);
  });

  it("needs the framework's import and a body-less method", async () => {
    const facts = await readSnippet("java", {
      "Api.java": ["interface Api {", '  @GET("/users")', "  Call<List<User>> users();", "}", ""].join("\n"),
      "Impl.java": ["import retrofit2.http.GET;", "class Impl {", '  @GET("/runs")', "  Call<Void> runs() { return call(); }", "}", ""].join("\n"),
    });
    expect(rows(facts)).toEqual([]);
  });

  it("keeps a method whose annotation path is not a literal as an unread site", async () => {
    const model = await readSnippetModel("java", {
      "Api.java": ["import retrofit2.http.GET;", "interface Api {", "  String BASE = \"x\";", "  @GET(Paths.USERS)", "  Call<List<User>> users();", "}", ""].join("\n"),
    });
    expect(model.unread.filter((site) => site.callee.startsWith("annotation-route")).map((site) => `${site.reason} ${site.impl}`)).toEqual(["dynamic-path Api.users"]);
  });
});
