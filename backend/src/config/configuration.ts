/**
 * Konfigurasi backend PTSP.
 *
 * Kredensial (DATABASE_URL, R2_*) WAJIB diberikan lewat environment / backend/.env.
 * Tidak ada nilai cadangan di kode supaya rahasia tidak ikut ter-commit ke git.
 */
function isPlaceholder(val: string): boolean {
  return (
    val === '' ||
    val.startsWith('your_') ||
    val.includes('your-r2-worker') ||
    val.includes('password@host') ||
    val.includes('<isi')
  );
}

function optionalEnv(name: string, fallback: string): string {
  const val = (process.env[name] || '').trim();
  return isPlaceholder(val) ? fallback : val;
}

function requiredEnv(name: string, missing: string[]): string {
  const val = (process.env[name] || '').trim();
  if (isPlaceholder(val)) {
    missing.push(name);
    return '';
  }
  return val;
}

export default () => {
  const missing: string[] = [];
  const config = {
    port: parseInt(process.env.PORT, 10) || 3003,
    database: {
      url: requiredEnv('DATABASE_URL', missing),
    },
    r2: {
      accountId: requiredEnv('R2_ACCOUNT_ID', missing),
      accessKeyId: requiredEnv('R2_ACCESS_KEY_ID', missing),
      secretAccessKey: requiredEnv('R2_SECRET_ACCESS_KEY', missing),
      bucket: optionalEnv('R2_BUCKET', 'acca'),
      publicBaseUrl: requiredEnv('R2_PUBLIC_BASE_URL', missing),
      ptspFolder: optionalEnv('R2_PTSP_FOLDER', 'PTSP'),
    },
    cors: {
      origins: optionalEnv(
        'CORS_ORIGIN',
        'http://localhost:3000,http://localhost:3001,http://localhost:3003,https://ptsp.icgowa.sch.id,http://ptsp1.icgowa.sch.id,https://ptsp1.icgowa.sch.id',
      )
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    },
    throttle: {
      ttl: parseInt(process.env.THROTTLE_TTL, 10) || 60000,
      limit: parseInt(process.env.THROTTLE_LIMIT, 10) || 60,
    },
  };

  if (missing.length > 0) {
    throw new Error(
      `[PTSP] Variabel environment wajib belum diisi: ${missing.join(', ')}. ` +
        'Isi di backend/.env (lihat backend/.env.example).',
    );
  }
  return config;
};
