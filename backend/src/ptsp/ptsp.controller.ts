import {
  Controller,
  Post,
  Get,
  Body,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
  Query,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { PtspService } from './ptsp.service';
import { R2StorageService } from '../storage/r2-storage.service';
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

/** Subfolder R2 yang boleh dipakai form PTSP. */
const UPLOAD_SUBFOLDERS = [
  'documents',
  'sosialisasi',
  'peminjaman-sarana',
  'penelitian',
  'legalisir',
  'ganti-ijazah',
  'magang',
  'mutasi',
  'pengaduan',
];

@Controller('ptsp')
export class PtspController {
  constructor(
    private readonly ptspService: PtspService,
    private readonly storageService: R2StorageService,
  ) {}

  @Get('services')
  async getServices() {
    const result = {
      ok: true,
      services: [
        {
          id: 'buku-tamu',
          title: 'Buku Tamu Digital',
          subtitle: 'CATATAN KUNJUNGAN TAMU DIGITAL',
          icon: 'book',
          color: '#0891b2',
        },
        {
          id: 'sosialisasi',
          title: 'Pengajuan Sosialisasi',
          subtitle: 'PERMOHONAN KUNJUNGAN & SOSIALISASI',
          icon: 'megaphone',
          color: '#ea580c',
        },
        {
          id: 'izin-siswa',
          title: 'Izin Siswa Asrama',
          subtitle: 'IZIN PULANG ATAU KELUAR SISWA',
          icon: 'home',
          color: '#059669',
        },
        {
          id: 'peminjaman-sarana',
          title: 'Peminjaman Sarana',
          subtitle: 'PINJAM SARANA DAN PRASARANA',
          icon: 'truck',
          color: '#0891b2',
        },
        {
          id: 'izin-penelitian',
          title: 'Izin Penelitian',
          subtitle: 'RISET & PENGAMBILAN DATA',
          icon: 'microscope',
          color: '#3083FF',
        },
        {
          id: 'legalisir',
          title: 'Layanan Legalisir',
          subtitle: 'LEGALISIR IJAZAH & RAPOR ONLINE',
          icon: 'file-text',
          color: '#dc2626',
        },
        {
          id: 'ganti-ijazah',
          title: 'Ganti Ijazah Hilang',
          subtitle: 'SURAT KETERANGAN GANTI IJAZAH',
          icon: 'graduation-cap',
          color: '#db2777',
        },
        {
          id: 'izin-magang',
          title: 'Permohonan Magang',
          subtitle: 'PENGAJUAN PRAKTEK / MAGANG',
          icon: 'briefcase',
          color: '#d97706',
        },
        {
          id: 'mutasi-siswa',
          title: 'Mutasi Keluar Siswa',
          subtitle: 'PINDAH SEKOLAH KELUAR',
          icon: 'arrow-left-right',
          color: '#3083FF',
        },
        {
          id: 'pengaduan',
          title: 'Pengaduan Masyarakat',
          subtitle: 'LAYANAN PENGADUAN & ASPIRASI',
          icon: 'alert-circle',
          color: '#dc2626',
        },
      ],
    };
    const config = await this.ptspService.getPublicConfig();
    result.services = result.services.filter((service) => config.enabledServices.includes(service.id));
    return result;
  }

  /**
   * Upload file to Cloudflare R2 under folder PTSP
   */
  @Post('upload')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Query('subfolder') rawSubfolder?: string | string[],
  ) {
    if (!file) {
      throw new BadRequestException('Berkas tidak ditemukan dalam permintaan unggah.');
    }
    const requested = Array.isArray(rawSubfolder) ? rawSubfolder[0] : rawSubfolder;
    const subfolder = UPLOAD_SUBFOLDERS.includes(String(requested || '')) ? String(requested) : 'documents';

    const res = await this.storageService.uploadFile(
      file.buffer,
      file.originalname,
      subfolder,
      10, // Max 10MB
    );

    return {
      ok: true,
      message: 'Berkas berhasil diunggah',
      ...res,
    };
  }

  // 1. SOSIALISASI
  @Post('submit/sosialisasi')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitSosialisasi(@Body() dto: SubmitSosialisasiDto) {
    await this.ptspService.assertServiceEnabled('sosialisasi');
    return this.ptspService.submitSosialisasi(dto);
  }

  // 2. PEMINJAMAN SARANA
  @Post('submit/peminjaman-sarana')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitPeminjamanSarana(@Body() dto: SubmitPeminjamanSaranaDto) {
    await this.ptspService.assertServiceEnabled('peminjaman-sarana');
    return this.ptspService.submitPeminjamanSarana(dto);
  }

  // 3. IZIN PENELITIAN
  @Post('submit/izin-penelitian')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitIzinPenelitian(@Body() dto: SubmitIzinPenelitianDto) {
    await this.ptspService.assertServiceEnabled('izin-penelitian');
    return this.ptspService.submitIzinPenelitian(dto);
  }

  // 4. LAYANAN LEGALISIR
  @Post('submit/legalisir')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitLegalisir(@Body() dto: SubmitLegalisirDto) {
    await this.ptspService.assertServiceEnabled('legalisir');
    return this.ptspService.submitLegalisir(dto);
  }

  // 5. GANTI IJAZAH HILANG
  @Post('submit/pengganti-ijazah')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitPenggantiIjazah(@Body() dto: SubmitPenggantiIjazahDto) {
    await this.ptspService.assertServiceEnabled('ganti-ijazah');
    return this.ptspService.submitPenggantiIjazah(dto);
  }

  // 6. PERMOHONAN MAGANG
  @Post('submit/izin-magang')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitIzinMagang(@Body() dto: SubmitIzinMagangDto) {
    await this.ptspService.assertServiceEnabled('izin-magang');
    return this.ptspService.submitIzinMagang(dto);
  }

  // 7. MUTASI SISWA
  @Post('submit/mutasi-siswa')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitMutasiSiswa(@Body() dto: SubmitMutasiSiswaDto) {
    await this.ptspService.assertServiceEnabled('mutasi-siswa');
    return this.ptspService.submitMutasiSiswa(dto);
  }

  // 8. PENGADUAN MASYARAKAT
  @Post('submit/pengaduan')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitPengaduan(@Body() dto: SubmitPengaduanDto) {
    await this.ptspService.assertServiceEnabled('pengaduan');
    return this.ptspService.submitPengaduan(dto);
  }

  // 9. IZIN SISWA ASRAMA
  @Post('submit/izin-siswa')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitIzinSiswa(@Body() dto: SubmitIzinSiswaDto) {
    await this.ptspService.assertServiceEnabled('izin-siswa');
    return this.ptspService.submitIzinSiswa(dto);
  }

  // 10. BUKU TAMU DIGITAL
  @Post('submit/buku-tamu')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async submitBukuTamu(@Body() dto: SubmitBukuTamuDto) {
    await this.ptspService.assertServiceEnabled('buku-tamu');
    return this.ptspService.submitBukuTamu(dto);
  }
}
