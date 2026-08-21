interface ApiKey {
  created_at: string;
  id: string;
  last_used_at: string | null;
  name: string;
}
//#endregion
//#region src/common/interfaces/attachment.interface.d.ts
interface AttachmentData {
  id: string;
  filename?: string;
  size: number;
  content_type: string;
  content_disposition: 'inline' | 'attachment';
  content_id?: string;
  download_url: string;
  expires_at: string;
}
//#endregion
//#region src/common/interfaces/delete-option.interface.d.ts
