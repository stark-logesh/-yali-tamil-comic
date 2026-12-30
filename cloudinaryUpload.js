const path = require("node:path");
const { v2: cloudinary } = require("cloudinary");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB per image
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return "png";
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function validateImageFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    const err = new Error("Please choose a valid image file.");
    err.status = 400;
    throw err;
  }
  if (file.buffer.length > MAX_IMAGE_BYTES) {
    const err = new Error("Image exceeds the 5 MB maximum size limit.");
    err.status = 400;
    throw err;
  }
  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();
  const detected = detectImageType(file.buffer);
  if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIME_TYPES.has(mime) || !detected) {
    const err = new Error("Unsupported image format. Only JPG, JPEG, PNG, and WEBP images are allowed.");
    err.status = 400;
    throw err;
  }
  return detected;
}

function createCloudinaryService(options = {}) {
  if (options.mockClient) {
    return {
      isConfigured: () => true,
      uploadBuffer: options.mockClient.uploadBuffer,
      destroyImage: options.mockClient.destroyImage
    };
  }

  function getCreds() {
    return {
      cloud_name: String(options.cloudName ?? process.env.CLOUDINARY_CLOUD_NAME ?? "").trim(),
      api_key: String(options.apiKey ?? process.env.CLOUDINARY_API_KEY ?? "").trim(),
      api_secret: String(options.apiSecret ?? process.env.CLOUDINARY_API_SECRET ?? "").trim()
    };
  }

  function isConfigured() {
    const c = getCreds();
    return Boolean(c.cloud_name && c.api_key && c.api_secret);
  }

  function ensureConfigured() {
    const c = getCreds();
    if (!c.cloud_name || !c.api_key || !c.api_secret) {
      const err = new Error(
        "Cloudinary credentials are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET."
      );
      err.status = 503;
      throw err;
    }
    cloudinary.config({
      cloud_name: c.cloud_name,
      api_key: c.api_key,
      api_secret: c.api_secret,
      secure: true
    });
  }

  function uploadBuffer(buffer, { folder = "yali-comics" } = {}) {
    ensureConfigured();
    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: "image",
          allowed_formats: ["jpg", "jpeg", "png", "webp"],
          unique_filename: true
        },
        (error, result) => {
          if (error || !result?.secure_url) {
            const err = new Error(error?.message || "Cloudinary upload failed.");
            err.status = 502;
            return reject(err);
          }
          resolve({
            url: result.secure_url,
            public_id: result.public_id || ""
          });
        }
      );
      stream.end(buffer);
    });
  }

  async function destroyImage(publicId) {
    if (!publicId || !isConfigured()) return false;
    ensureConfigured();
    try {
      await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
      return true;
    } catch {
      return false;
    }
  }

  if (isConfigured()) {
    ensureConfigured();
  }

  return {
    isConfigured,
    ensureConfigured,
    uploadBuffer,
    destroyImage
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  validateImageFile,
  createCloudinaryService
};
