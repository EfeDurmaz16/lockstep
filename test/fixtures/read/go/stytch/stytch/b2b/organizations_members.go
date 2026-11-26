// Excerpt of stytchauth/stytch-go at f9d86e20c3eb41cdddd531b3eb1de65616b98aca, MIT license.
// stytch/b2b/organizations_members.go lines 1, 9-21, 24-33 and 69-93 (the other methods are cut).
package b2b

import (
	"context"
	"fmt"
	"net/url"

	"github.com/stytchauth/stytch-go/v18/stytch"
	"github.com/stytchauth/stytch-go/v18/stytch/b2b/organizations/members"
)

type OrganizationsMembersClient struct {
	C stytch.Client
}

func NewOrganizationsMembersClient(c stytch.Client) *OrganizationsMembersClient {
	return &OrganizationsMembersClient{
		C: c,
	}
}

// Delete: Deletes a Member specified by `organization_id` and `member_id`.
func (c *OrganizationsMembersClient) Delete(
	ctx context.Context,
	body *members.DeleteParams,
	methodOptions ...*members.DeleteRequestOptions,
) (*members.DeleteResponse, error) {
	headers := make(map[string][]string)
	for _, methodOption := range methodOptions {
		headers = methodOption.AddHeaders(headers)
	}

	var retVal members.DeleteResponse
	err := c.C.NewRequest(
		ctx,
		stytch.RequestParams{
			Method:      "DELETE",
			Path:        fmt.Sprintf("/v1/b2b/organizations/%s/members/%s", url.PathEscape(body.OrganizationID), url.PathEscape(body.MemberID)),
			QueryParams: nil,
			Body:        nil,
			V:           &retVal,
			Headers:     headers,
		},
	)
	return &retVal, err
}
