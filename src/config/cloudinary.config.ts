import { registerAs } from '@nestjs/config';

/**
 * Cloudinary file storage. Enabled when CLOUDINARY_URL
 * (cloudinary://<api_key>:<api_secret>@<cloud_name>) is set; otherwise the
 * Firebase Storage path in UploadService is used.
 *
 * CLOUDINARY_ROOT_FOLDER separates environments inside one Cloudinary account
 * (e.g. `freshbhoj` for production, `freshbhoj-dev` locally).
 */
export default registerAs('cloudinary', () => ({
  url: process.env.CLOUDINARY_URL || '',
  rootFolder: (process.env.CLOUDINARY_ROOT_FOLDER || 'freshbhoj').replace(/^\/+|\/+$/g, ''),
}));
