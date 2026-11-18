// Snippet of launchdarkly/ldcli cmd/resources/resource_cmds.go at 9b9f5c5bb60344b3c5dd7bae0909773a89519586
// (Apache-2.0, Copyright 2024 Catamorphic, Co.). Five generated OperationData records, lines 559-570,
// 1786-1797, 4213-4224, 4696-4707 and 5399-5410, inside a wrapper written for this fixture.
package resources

func addSnippetCmds() {
	NewOperationCmd(gen_AccessTokensResourceCmd, client, markdownRenderer, OperationData{
		Short:                 "Create access token",
		Long:                  "Create a new access token.",
		Use:                   "create",
		Params:                []Param{},
		HTTPMethod:            "POST",
		HasBody:               true,
		IsBeta:                false,
		RequiresBody:          true,
		Path:                  "/api/v2/tokens",
		SupportsSemanticPatch: false,
	})
	NewOperationCmd(gen_AccountUsageBetaResourceCmd, client, markdownRenderer, OperationData{
		Short:                 "Get SDK versions usage details",
		Long:                  "Get detailed SDK version usage data for your account, including version information, EOL status, and relay proxy metadata. Refreshed hourly, returns the max version for each SDK observed in the last 24 hours, including those without EOL metadata available.\u003cbr/\u003e\u003cbr/\u003eThis endpoint provides comprehensive information about SDK versions in use across your projects and environments.",
		Use:                   "get-sdk-versions-details",
		Params:                []Param{},
		HTTPMethod:            "GET",
		HasBody:               false,
		IsBeta:                true,
		RequiresBody:          false,
		Path:                  "/api/v2/usage/sdk-versions/details",
		SupportsSemanticPatch: false,
	})
	NewOperationCmd(gen_AnnouncementsResourceCmd, client, markdownRenderer, OperationData{
		Short:                 "Create an announcement",
		Long:                  "Create an announcement",
		Use:                   "create-public",
		Params:                []Param{},
		HTTPMethod:            "POST",
		HasBody:               true,
		IsBeta:                false,
		RequiresBody:          true,
		Path:                  "/api/v2/announcements",
		SupportsSemanticPatch: false,
	})
	NewOperationCmd(gen_ApprovalRequestsResourceCmd, client, markdownRenderer, OperationData{
		Short:                 "Create approval request",
		Long:                  "Create an approval request.\n\nThis endpoint requires a list of `instructions`, in semantic patch format, that will be applied when the approval request is approved and applied.\n\n### Flags\n\nIf you are creating an approval request for a flag, you can use the following `instructions`:\n\n- `addVariation`\n- `removeVariation`\n- `updateVariation`\n- `updateDefaultVariation`\n\nFor details on using these instructions, read [Update feature flag](https://launchdarkly.com/docs/api/feature-flags/patch-feature-flag).\n\nTo create an approval for a flag specific to an environment, use [Create approval request for a flag](https://launchdarkly.com/docs/api/approvals/post-approval-request-for-flag).\n\n### AgentControl\n\nIf you are creating an approval request for an AgentControl config, you can use the semantic patch instructions listed under [Update config targeting](https://launchdarkly.com/docs/api/agent-control/patch-ai-config-targeting).\n\n### Segments\n\nIf you are creating an approval request for a segment, you can use the semantic patch instructions listed under [Patch segment](https://launchdarkly.com/docs/api/segments/patch-segment).\n",
		Use:                   "create",
		Params:                []Param{},
		HTTPMethod:            "POST",
		HasBody:               true,
		IsBeta:                false,
		RequiresBody:          true,
		Path:                  "/api/v2/approval-requests",
		SupportsSemanticPatch: true,
	})
	NewOperationCmd(gen_CodeRefsResourceCmd, client, markdownRenderer, OperationData{
		Short:                 "Get links to code reference repositories for each project",
		Long:                  "Get links for all projects that have code references.",
		Use:                   "get-root-statistic",
		Params:                []Param{},
		HTTPMethod:            "GET",
		HasBody:               false,
		IsBeta:                false,
		RequiresBody:          false,
		Path:                  "/api/v2/code-refs/statistics",
		SupportsSemanticPatch: false,
	})
}
