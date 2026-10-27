import { Injectable, Logger, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database/database.service';
import { withSchoolOffset, todaySchoolDate } from '../common/validators/date.validators';
import { v4 as uuidv4 } from 'uuid';
import * as crypto from 'crypto';
import {
  SubmitSosialisasiDto,
  SubmitPeminjamanSaranaDto,
  SubmitIzinPenelitianDto,
  SubmitLegalisirDto,
  SubmitPenggantiIjazahDto,
  SubmitIzinMagangDto,
  SubmitMutasiSiswaDto,
  SubmitPengaduanDto,
  SubmitIzinSiswaDto,
  SubmitBukuTamuDto,
} from './dto/ptsp-submissions.dto';

export interface SubmissionResult {
  ok: boolean;
  tracking_token: string;
  short_code: string;
  service_type: string;
  created_at: string;
  message: string;
}

@Injectable()
export class PtspService {
  private readonly logger = new Logger(PtspService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Membaca pengaturan menu & WA yang disimpan halaman Layanan PTSP di acca-new
   * (site_settings.ptsp_service_config). Jika database tidak bisa dibaca, lempar 503
   * agar frontend TIDAK menampilkan semua menu sebagai cadangan.
   */
  async getPublicConfig() {
    let row: { value: string } | null;
    try {
      row = await this.db.queryOne<{ value: string }>(
        'SELECT value FROM site_settings WHERE key = $1 LIMIT 1', ['ptsp_service_config'],
      );
    } catch (error: any) {
      this.logger.error(`Gagal membaca konfigurasi layanan PTSP: ${error.message}`);
      throw new ServiceUnavailableException('Pengaturan layanan PTSP sedang tidak dapat dimuat. Silakan coba lagi.');
    }
    const defaults = {
      enabledServices: ['buku-tamu', 'sosialisasi', 'izin-siswa', 'peminjaman-sarana', 'izin-penelitian', 'legalisir', 'ganti-ijazah', 'izin-magang', 'mutasi-siswa', 'pengaduan'],
      waEnabled: true,
      waMessageTemplate: 'Halo {nama}, permohonan {layanan} Anda berhasil diterima. Kode lacak: {kode_lacak}. Gunakan kode tersebut untuk memantau status permohonan.',
    };
    try {
      const config = row?.value ? JSON.parse(row.value) : {};
      return {
        enabledServices: Array.isArray(config.enabledServices) ? config.enabledServices : defaults.enabledServices,
        waEnabled: config.waEnabled !== false,
        waMessageTemplate: typeof config.waMessageTemplate === 'string' ? config.waMessageTemplate : defaults.waMessageTemplate,
      };
    } catch { return defaults; }
  }

  async assertServiceEnabled(serviceId: string) {
    const config = await this.getPublicConfig();
    if (!config.enabledServices.includes(serviceId)) {
      throw new BadRequestException('Layanan ini sedang tidak tersedia.');
    }
  }

  private async completeSubmission(dto: any, tracking_token: string, short_code: string, service_type: string, message: string): Promise<SubmissionResult> {
    // Konfirmasi WA dikirim di latar belakang agar pemohon tidak menunggu provider WA (maks. 10 detik).
    // sendApplicantWhatsApp sudah menangkap seluruh error-nya sendiri.
    void this.sendApplicantWhatsApp(dto, tracking_token, short_code, service_type);
    return { ok: true, tracking_token, short_code, service_type, created_at: new Date().toISOString(), message };
  }

  /**
   * Ambil akun WA untuk fitur PTSP dengan urutan yang SAMA seperti acca-new (lib/wa-sender.ts):
   * 1. Pengaturan terpusat `wa_accounts_v3` + `wa_feature_account_map` (Pengaturan Umum → Akun WhatsApp).
   *    Jika ada, ini satu-satunya sumber: PTSP tanpa akun / akun nonaktif = tidak mengirim.
   * 2. Format lama: wa_provider_ptsp / wa_token_ptsp (ditulis ulang acca-new setiap simpan),
   *    lalu wa_accounts_v2_ptsp dan wa_api_token hanya sebagai cadangan terakhir.
   */
  private async resolveWaAccount(): Promise<{ provider: string; token: string; accountId?: string } | { skip: string }> {
    const settings = await this.db.query<{ key: string; value: string }>(
      'SELECT key, value FROM site_settings WHERE key = ANY($1::text[])',
      [['wa_accounts_v3', 'wa_feature_account_map', 'wa_provider_ptsp', 'wa_token_ptsp', 'wa_accounts_v2_ptsp', 'wa_api_token', 'wa_provider']],
    );
    const map: Record<string, string> = Object.fromEntries(settings.map((item) => [item.key, item.value || '']));

    if (map.wa_accounts_v3 && map.wa_accounts_v3.trim()) {
      try {
        const accounts = JSON.parse(map.wa_accounts_v3);
        const assignments = JSON.parse(map.wa_feature_account_map || '{}');
        const accountId = assignments?.ptsp;
        const account = Array.isArray(accounts) ? accounts.find((item: any) => item?.id === accountId) : null;
        if (!accountId || !account) return { skip: 'Belum ada akun WhatsApp yang ditugaskan ke PTSP (Pengaturan Umum → Akun WhatsApp).' };
        if (account.enabled === false) return { skip: `Akun WhatsApp "${account.name || accountId}" untuk PTSP sedang nonaktif.` };
        return { provider: String(account.provider || 'fonnte'), token: String(account.token || ''), accountId: String(accountId) };
      } catch {
        return { skip: 'Pengaturan akun WhatsApp terpusat (wa_accounts_v3) tidak valid.' };
      }
    }

    const provider = map.wa_provider_ptsp || map.wa_provider || 'fonnte';
    let token = map.wa_token_ptsp || '';
    if (!token && map.wa_accounts_v2_ptsp) {
      try {
        const accounts = JSON.parse(map.wa_accounts_v2_ptsp);
        token = (Array.isArray(accounts) ? (accounts.find((a: any) => a?.isSelected) || accounts[0]) : null)?.token || '';
      } catch { /* abaikan format lama yang rusak */ }
    }
    if (!token) token = map.wa_api_token || '';
    return { provider, token };
  }

  /** Normalisasi nomor Indonesia ke format 62xxxxxxxxxx; null bila tidak valid. */
  private normalizeWaNumber(raw: string): string | null {
    let digits = String(raw || '').replace(/\D/g, '');
    if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
    else if (digits.startsWith('8')) digits = `62${digits}`;
    if (!/^62\d{8,13}$/.test(digits)) return null;
    return digits;
  }

  /** Menilai respons provider dari JSON-nya (bukan pencarian kata di teks mentah). */
  private isProviderSuccess(provider: string, httpOk: boolean, detail: string): boolean {
    if (!httpOk) return false;
    let data: any = null;
    try { data = JSON.parse(detail); } catch { return false; }
    const isTrue = (v: unknown) => v === true || v === 'true';
    if (provider === 'watzap') return isTrue(data?.success) || String(data?.status) === '200';
    if (provider === 'ultramsg') return isTrue(data?.sent) || isTrue(data?.success);
    // fonnte
    if (data?.status === false || data?.status === 'false') return false;
    return isTrue(data?.status) || /kirim|sent|pending|queue/i.test(String(data?.detail || data?.process || ''));
  }

  /**
   * Catat ke ptsp_wa_log. Baris dengan wa_sent=false & retry_count < 3 dikirim/dicoba ulang otomatis
   * oleh pemroses antrean acca-new (lib/ptsp-wa.ts, berjalan tiap 1 menit). `final` = kegagalan permanen (nomor tidak valid,
   * akun belum diatur) → retry_count langsung 3 agar tidak dikirim terlambat di kemudian hari.
   */
  private async logWa(trackingToken: string, shortCode: string, phone: string, serviceType: string, message: string, sent: boolean, detail: string, final = false) {
    try {
      await this.db.query(
        `INSERT INTO ptsp_wa_log (tracking_id, short_code, no_wa, service_type, status_changed, message_sent, wa_sent, wa_sent_at, wa_response, retry_count, created_at) VALUES ($1,$2,$3,$4,1,$5,$6,CASE WHEN $6 THEN timezone('utc'::text, now()) ELSE NULL END,$7,$8,timezone('utc'::text, now()))`,
        [trackingToken, shortCode, phone.slice(0, 30), serviceType, message, sent, detail.slice(0, 2000), final ? 3 : 0],
      );
    } catch (error: any) {
      this.logger.warn(`Gagal menulis ptsp_wa_log ${shortCode}: ${error.message}`);
    }
  }


  private async sendApplicantWhatsApp(dto: any, tracking_token: string, short_code: string, service_type: string) {
    const rawPhone = String(dto.wa || '').trim();
    if (!rawPhone || /^0+$/.test(rawPhone)) return;
    let message = '';
    try {
      const config = await this.getPublicConfig();
      if (!config.waEnabled) return;

      const name = String(dto.nama || dto.nama_siswa || 'Pemohon');
      message = config.waMessageTemplate
        .replaceAll('{nama}', name)
        .replaceAll('{layanan}', service_type)
        .replaceAll('{kode_lacak}', short_code);

      const target = this.normalizeWaNumber(rawPhone);
      if (!target) {
        await this.logWa(tracking_token, short_code, rawPhone, service_type, message, false, `Nomor WhatsApp tidak valid: ${rawPhone}`, true);
        return;
      }

      const account = await this.resolveWaAccount();
      if ('skip' in account) {
        this.logger.warn(`Konfirmasi WA ${short_code} tidak dikirim: ${account.skip}`);
        await this.logWa(tracking_token, short_code, target, service_type, message, false, account.skip, true);
        return;
      }
      const { provider, token } = account;
      if (provider === 'baileys') {
        // Sesi Baileys hidup di proses acca-new (apps/web), tidak bisa dipakai dari backend PTSP.
        // Sesi Baileys hanya ada di acca-new: antrekan, acca-new mengirimnya dalam ±1 menit.
        await this.logWa(tracking_token, short_code, target, service_type, message, false, 'Menunggu dikirim acca-new (provider Baileys).');
        return;
      }
      if (!token) {
        const reason = `Token API WhatsApp untuk provider ${provider} belum diisi.`;
        this.logger.warn(`Konfirmasi WA ${short_code} tidak dikirim: ${reason}`);
        await this.logWa(tracking_token, short_code, target, service_type, message, false, reason, true);
        return;
      }

      let response: Response;
      if (provider === 'watzap') {
        response = await fetch('https://www.watzap.me/api/send', { method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/json' }, body: JSON.stringify({ number: target, message }), signal: AbortSignal.timeout(10000) });
      } else if (provider === 'ultramsg') {
        response = await fetch(`https://api.ultramsg.com/instance/${encodeURIComponent(token)}/messages/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, to: target, body: message }), signal: AbortSignal.timeout(10000) });
      } else if (provider === 'fonnte') {
        response = await fetch('https://api.fonnte.com/send', { method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/json' }, body: JSON.stringify({ target, message }), signal: AbortSignal.timeout(10000) });
      } else {
        const reason = `Provider WhatsApp tidak dikenali: ${provider}`;
        await this.logWa(tracking_token, short_code, target, service_type, message, false, reason, true);
        return;
      }
      const detail = await response.text();
      const sent = this.isProviderSuccess(provider, response.ok, detail);
      await this.logWa(tracking_token, short_code, target, service_type, message, sent, `[${provider} HTTP ${response.status}] ${detail}`);
      if (!sent) this.logger.warn(`Konfirmasi WA ${short_code} gagal, akan dicoba ulang oleh acca-new: ${detail.slice(0, 200)}`);
    } catch (error: any) {
      this.logger.warn(`Konfirmasi WA ${short_code} gagal: ${error.message}`);
      if (message) {
        const retryTarget = this.normalizeWaNumber(rawPhone);
        await this.logWa(tracking_token, short_code, retryTarget || rawPhone, service_type, message, false, `Error: ${error.message}`, !retryTarget);
      }
    }
  }

  /**
   * Pastikan URL berkas berasal dari hasil unggah PTSP sendiri (R2 bucket, folder PTSP),
   * bukan tautan sembarang yang nantinya dibuka petugas di acca-new.
   */
  private assertOwnFileUrl(url: string | undefined | null, label: string, required = true) {
    const value = String(url || '').trim();
    if (!value) {
      if (required) throw new BadRequestException(`${label} wajib diunggah.`);
      return;
    }
    const base = String(this.configService.get<string>('r2.publicBaseUrl') || '').replace(/\/$/, '');
    const folder = this.configService.get<string>('r2.ptspFolder') || 'PTSP';
    const prefix = `${base}/${folder}/`;
    if (!base || !value.startsWith(prefix) || value.includes('..')) {
      throw new BadRequestException(`${label} tidak valid. Silakan unggah ulang berkas.`);
    }
  }

  /** Validasi rentang tanggal 'YYYY-MM-DD' (selesai >= mulai, mulai tidak di masa lalu). */
  private assertDateRange(start: string, end: string, label: string, opts: { notPast?: boolean } = {}) {
    if (end < start) {
      throw new BadRequestException(`Tanggal selesai ${label} tidak boleh sebelum tanggal mulai.`);
    }
    if (opts.notPast && start < todaySchoolDate()) {
      throw new BadRequestException(`Tanggal mulai ${label} tidak boleh tanggal yang sudah lewat.`);
    }
  }

  /** Tanggal lahir tidak boleh di masa depan. */
  private assertBirthDate(date: string) {
    if (date > todaySchoolDate()) {
      throw new BadRequestException('Tanggal lahir tidak boleh melebihi hari ini.');
    }
  }

  /**
   * Generates a collision-resistant human-readable short code (e.g. PTSP-A8X92K)
   */
  private async generateUniqueShortCode(): Promise<string> {
    const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // base32 without confusing 0/O, 1/I
    for (let attempt = 0; attempt < 5; attempt++) {
      let code = 'PTSP-';
      const randomBytes = crypto.randomBytes(6);
      for (let i = 0; i < 6; i++) {
        code += chars[randomBytes[i] % chars.length];
      }

      // Check for collision in ptsp_master_tracking
      const existing = await this.db.queryOne(
        'SELECT id FROM ptsp_master_tracking WHERE short_code = $1',
        [code],
      );
      if (!existing) {
        return code;
      }
    }
    // Fallback timestamp code
    return `PTSP-${Date.now().toString(36).toUpperCase()}`;
  }

  // 1. SOSIALISASI
  async submitSosialisasi(dto: SubmitSosialisasiDto): Promise<SubmissionResult> {
    this.assertOwnFileUrl(dto.file_url, 'Surat permohonan');
    const rencanaWaktu = withSchoolOffset(dto.rencana_waktu);
    if (dto.rencana_waktu.slice(0, 10) < todaySchoolDate()) {
      throw new BadRequestException('Tanggal pelaksanaan sosialisasi tidak boleh tanggal yang sudah lewat.');
    }
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Pengajuan Sosialisasi';
    const table_name = 'ptsp_sosialisasi';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_sosialisasi (
          nama, wa, instansi, jenis, tujuan, target, jumlah_tim, rencana_waktu,
          file_url, tracking_token, status, created_at, updated_at, storage_type
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, 1, timezone('utc'::text, now()), timezone('utc'::text, now()), 'cloudflare_r2'
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.wa,
        dto.instansi,
        dto.jenis,
        dto.tujuan,
        dto.target,
        dto.jumlah_tim,
        rencanaWaktu,
        dto.file_url,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Pengajuan Sosialisasi berhasil dikirim!');
  }

  // 2. PEMINJAMAN SARANA
  async submitPeminjamanSarana(dto: SubmitPeminjamanSaranaDto): Promise<SubmissionResult> {
    this.assertOwnFileUrl(dto.file_proposal, 'Proposal / Surat Permohonan');
    const mulai = withSchoolOffset(dto.tanggal_mulai);
    const selesai = withSchoolOffset(dto.tanggal_selesai);
    if (new Date(selesai).getTime() <= new Date(mulai).getTime()) {
      throw new BadRequestException('Waktu selesai peminjaman harus setelah waktu mulai.');
    }
    if (dto.tanggal_mulai.slice(0, 10) < todaySchoolDate()) {
      throw new BadRequestException('Tanggal mulai peminjaman tidak boleh tanggal yang sudah lewat.');
    }
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Peminjaman Sarana';
    const table_name = 'ptsp_peminjaman_sarana';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_peminjaman_sarana (
          nama, wa, alamat, file_proposal, tanggal_mulai, tanggal_selesai,
          tracking_token, status, created_at, updated_at, storage_type
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, 1, timezone('utc'::text, now()), timezone('utc'::text, now()), 'cloudflare_r2'
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.wa,
        dto.alamat,
        dto.file_proposal,
        mulai,
        selesai,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Peminjaman Sarana berhasil dikirim!');
  }

  // 3. IZIN PENELITIAN
  async submitIzinPenelitian(dto: SubmitIzinPenelitianDto): Promise<SubmissionResult> {
    this.assertOwnFileUrl(dto.file_proposal, 'Surat permohonan izin meneliti');
    this.assertDateRange(dto.tanggal_mulai, dto.tanggal_selesai, 'penelitian', { notPast: true });
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Izin Penelitian';
    const table_name = 'ptsp_izin_penelitian';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_izin_penelitian (
          nama, wa, instansi, instansi_sekolah, judul_penelitian, tanggal_mulai, tanggal_selesai,
          file_proposal, tracking_token, status, created_at, updated_at, storage_type
        ) VALUES (
          $1, $2, $3, $3, $4, $5, $6,
          $7, $8, 1, timezone('utc'::text, now()), timezone('utc'::text, now()), 'cloudflare_r2'
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.wa,
        dto.instansi,
        dto.judul_penelitian,
        dto.tanggal_mulai,
        dto.tanggal_selesai,
        dto.file_proposal,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Izin Penelitian berhasil dikirim!');
  }

  // 4. LAYANAN LEGALISIR
  async submitLegalisir(dto: SubmitLegalisirDto): Promise<SubmissionResult> {
    this.assertOwnFileUrl(dto.file_dokumen, 'Scan dokumen asli');
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Layanan Legalisir';
    const table_name = 'ptsp_legalisir';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_legalisir (
          nama, wa, jenis_dokumen, jumlah_lembar, file_dokumen,
          tracking_token, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.wa,
        dto.jenis_dokumen,
        dto.jumlah_lembar || 1,
        dto.file_dokumen,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Layanan Legalisir berhasil dikirim!');
  }

  // 5. GANTI IJAZAH HILANG
  async submitPenggantiIjazah(dto: SubmitPenggantiIjazahDto): Promise<SubmissionResult> {
    this.assertBirthDate(dto.tanggal_lahir);
    this.assertOwnFileUrl(dto.file_copy_ijazah, 'Foto copy ijazah');
    this.assertOwnFileUrl(dto.file_copy_ktp, 'Foto copy KTP');
    this.assertOwnFileUrl(dto.file_pas_foto, 'Pas foto 3x4');
    this.assertOwnFileUrl(dto.file_surat_kehilangan, 'Surat keterangan kehilangan');
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Ganti Ijazah Hilang';
    const table_name = 'ptsp_pengganti_ijazah';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_pengganti_ijazah (
          nama_siswa, wa, tempat_lahir, tanggal_lahir, alamat, nisn,
          file_copy_ijazah, file_copy_ktp, file_pas_foto, file_surat_kehilangan,
          tracking_token, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10,
          $11, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlForm, [
        dto.nama_siswa,
        dto.wa,
        dto.tempat_lahir,
        dto.tanggal_lahir,
        dto.alamat,
        dto.nisn,
        dto.file_copy_ijazah || null,
        dto.file_copy_ktp || null,
        dto.file_pas_foto || null,
        dto.file_surat_kehilangan || null,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Pengganti Ijazah Hilang berhasil dikirim!');
  }

  // 6. PERMOHONAN MAGANG
  async submitIzinMagang(dto: SubmitIzinMagangDto): Promise<SubmissionResult> {
    this.assertOwnFileUrl(dto.file_surat_pengantar, 'Surat pengantar');
    this.assertDateRange(dto.tanggal_mulai, dto.tanggal_selesai, 'magang', { notPast: true });
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Permohonan Magang';
    const table_name = 'ptsp_izin_magang';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_izin_magang (
          nama, wa, sekolah_kampus, jurusan, tanggal_mulai, tanggal_selesai,
          file_surat_pengantar, tracking_token, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.wa,
        dto.sekolah_kampus,
        dto.jurusan,
        dto.tanggal_mulai,
        dto.tanggal_selesai,
        dto.file_surat_pengantar || null,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Izin Magang berhasil dikirim!');
  }

  // 7. MUTASI SISWA
  async submitMutasiSiswa(dto: SubmitMutasiSiswaDto): Promise<SubmissionResult> {
    this.assertBirthDate(dto.tanggal_lahir);
    this.assertOwnFileUrl(dto.file_permohonan_ortu, 'Surat permohonan mutasi dari orang tua');
    this.assertOwnFileUrl(dto.file_rekomendasi_tujuan, 'Surat rekomendasi sekolah tujuan', false);
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Mutasi Keluar Siswa';
    const table_name = 'ptsp_mutasi_siswa';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_mutasi_siswa (
          nama_siswa, tempat_lahir, tanggal_lahir, jenis_kelamin, nisn, kelas,
          nama_ibu, alasan_pindah, wa, file_permohonan_ortu, file_rekomendasi_tujuan,
          tracking_token, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11,
          $12, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlForm, [
        dto.nama_siswa,
        dto.tempat_lahir,
        dto.tanggal_lahir,
        dto.jenis_kelamin,
        dto.nisn,
        dto.kelas,
        dto.nama_ibu,
        dto.alasan_pindah,
        dto.wa,
        dto.file_permohonan_ortu || null,
        dto.file_rekomendasi_tujuan || null,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [tracking_token, short_code, dto.wa, service_type, table_name]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Mutasi Keluar Siswa berhasil dikirim!');
  }

  // 8. PENGADUAN MASYARAKAT
  async submitPengaduan(dto: SubmitPengaduanDto): Promise<SubmissionResult> {
    this.assertOwnFileUrl(dto.file_bukti, 'Berkas bukti', false);
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Pengaduan Masyarakat';
    const table_name = 'ptsp_pengaduan';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_pengaduan (
          nama, wa, jenis_laporan, isi_laporan, file_bukti,
          tracking_token, status, created_at, updated_at, storage_type
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, 1, timezone('utc'::text, now()), timezone('utc'::text, now()), 'cloudflare_r2'
        )
      `;
      await client.query(sqlForm, [
        dto.nama || 'Anonim',
        dto.wa || null,
        dto.jenis_laporan,
        dto.isi_laporan,
        dto.file_bukti || null,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [
        tracking_token,
        short_code,
        dto.wa || '0000000000',
        service_type,
        table_name,
      ]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Laporan Pengaduan Masyarakat berhasil dikirim!');
  }

  // 9. IZIN SISWA ASRAMA
  async submitIzinSiswa(dto: SubmitIzinSiswaDto): Promise<SubmissionResult> {
    this.assertDateRange(dto.tanggal_mulai, dto.tanggal_selesai, 'izin', { notPast: true });
    if (dto.alasan === 'Lainnya' && !String(dto.alasan_lainnya || '').trim()) {
      throw new BadRequestException('Alasan lainnya wajib diisi.');
    }
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Izin Siswa Asrama';
    const table_name = 'ptsp_izin_siswa';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_izin_siswa (
          nama, kelas, wa, alasan, alasan_lainnya, keterangan,
          tanggal_mulai, tanggal_selesai, tracking_token, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.kelas,
        dto.wa || null,
        dto.alasan,
        dto.alasan === 'Lainnya' ? dto.alasan_lainnya || null : null,
        dto.keterangan || null,
        dto.tanggal_mulai,
        dto.tanggal_selesai,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 1, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [
        tracking_token,
        short_code,
        dto.wa || '0000000000',
        service_type,
        table_name,
      ]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Permohonan Izin Siswa Asrama berhasil dikirim!');
  }

  // 10. BUKU TAMU DIGITAL
  async submitBukuTamu(dto: SubmitBukuTamuDto): Promise<SubmissionResult> {
    const tracking_token = uuidv4();
    const short_code = await this.generateUniqueShortCode();
    const service_type = 'Buku Tamu Digital';
    const table_name = 'ptsp_buku_tamu';

    await this.db.transaction(async (client) => {
      const sqlForm = `
        INSERT INTO ptsp_buku_tamu (
          nama, wa, instansi, tujuan, bertemu_dengan,
          tracking_token, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, 100, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlForm, [
        dto.nama,
        dto.wa || null,
        dto.instansi || null,
        dto.tujuan,
        dto.bertemu_dengan || null,
        tracking_token,
      ]);

      const sqlTrack = `
        INSERT INTO ptsp_master_tracking (
          tracking_token, short_code, no_wa, service_type, table_name, status, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 100, timezone('utc'::text, now()), timezone('utc'::text, now())
        )
      `;
      await client.query(sqlTrack, [
        tracking_token,
        short_code,
        dto.wa || '0000000000',
        service_type,
        table_name,
      ]);
    });

    return this.completeSubmission(dto, tracking_token, short_code, service_type, 'Catatan Kunjungan Buku Tamu berhasil disimpan!');
  }
}
