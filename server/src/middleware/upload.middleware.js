import multer from 'multer';
import path from 'path';

// Store files in memory so we can stream them to Cloudinary
const storage = multer.memoryStorage();

const videoMimes = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska', 'video/mkv'];
const imageMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/jpg'];
const allowedVideoExtensions = ['.mp4', '.webm', '.mov', '.mkv', '.m4v'];
const allowedImageExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];

const videoFileFilter = (req, file, cb) => {
  if (file.fieldname === 'video') {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const isVideoMime = videoMimes.includes(file.mimetype) || file.mimetype?.startsWith('video/');
    const isVideoExt = allowedVideoExtensions.includes(ext);
    if (!isVideoMime && !isVideoExt) {
      const err = new Error('Only MP4, WebM, MOV and MKV video files are allowed');
      err.statusCode = 400;
      return cb(err, false);
    }
  } else if (file.fieldname === 'thumbnail') {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const isImageMime = imageMimes.includes(file.mimetype) || file.mimetype?.startsWith('image/');
    const isImageExt = allowedImageExtensions.includes(ext);
    if (!isImageMime && !isImageExt) {
      const err = new Error('Only JPEG, PNG, WebP and GIF images are allowed');
      err.statusCode = 400;
      return cb(err, false);
    }
  }
  cb(null, true);
};

const imageFileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const isImageMime = imageMimes.includes(file.mimetype) || file.mimetype?.startsWith('image/');
  const isImageExt = allowedImageExtensions.includes(ext);
  if (!isImageMime && !isImageExt) {
    const err = new Error('Only JPEG, PNG, WebP and GIF images are allowed');
    err.statusCode = 400;
    return cb(err, false);
  }
  cb(null, true);
};

export const upload = multer({
  storage,
  fileFilter: videoFileFilter,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500 MB for videos
  },
});

export const imageUpload = multer({
  storage,
  fileFilter: imageFileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB strict limit for images
  },
});

// Field configs for common upload scenarios
export const videoUploadFields = upload.fields([
  { name: 'video', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 },
]);

export const avatarUpload = imageUpload.single('avatar');
export const bannerUpload = imageUpload.single('banner');
export const thumbnailUpload = imageUpload.single('thumbnail');
