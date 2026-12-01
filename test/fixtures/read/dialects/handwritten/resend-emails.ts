// @ts-nocheck
// Source: https://github.com/resend/resend-node at ebbf51acba963b06a7028f0f636d427d790fea82, src/emails/emails.ts
// Lines 43, 59-102 copied verbatim, then the closing brace of the class. License: MIT.
export class Emails {
  async create(
    payload: CreateEmailOptions,
    requestOptions: CreateEmailRequestOptions = {},
  ): Promise<CreateEmailResponse> {
    const body: CreateEmailOptions = { ...payload };

    if (payload.react) {
      body.html = await render(payload.react);
    }

    const data = await this.resend.post<CreateEmailResponseSuccess>(
      '/emails',
      parseEmailToApiOptions(body),
      requestOptions,
    );

    return data;
  }

  async get(
    id: string,
    requestOptions: RequestOptions = {},
  ): Promise<GetEmailResponse> {
    const data = await this.resend.get<GetEmailResponseSuccess>(
      `/emails/${id}`,
      requestOptions,
    );

    return data;
  }

  async list(
    options: ListEmailsOptions = {},
    requestOptions: RequestOptions = {},
  ): Promise<ListEmailsResponse> {
    const url = buildPaginationUrl('/emails', options);

    const data = await this.resend.get<ListEmailsResponseSuccess>(
      url,
      requestOptions,
    );

    return data;
  }
}
