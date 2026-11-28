import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeCanvasProps {
  value: string;
  size?: number;
  label?: string;
  allowDownload?: boolean;
  downloadFilename?: string;
}

export function QrCodeCanvas({
  value,
  size = 180,
  label = 'QR Code',
  allowDownload = false,
  downloadFilename = 'vanguardpass-ticket-qr.png',
}: QrCodeCanvasProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState<string>('');

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (active) {
          setDataUrl(url);
          setError('');
        }
      })
      .catch(() => {
        if (active) setError('Unable to render QR matrix');
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (error) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-100 p-4 text-xs text-slate-600">
        {error}
      </div>
    );
  }

  return (
    <div className="inline-flex flex-col items-center gap-2">
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={label}
          width={size}
          height={size}
          className="rounded-lg border border-slate-200 bg-white p-1.5"
        />
      ) : (
        <div
          style={{ width: size, height: size }}
          className="animate-pulse rounded-lg border border-slate-200 bg-slate-100"
        />
      )}
      {allowDownload && dataUrl && (
        <a
          href={dataUrl}
          download={downloadFilename}
          className="text-xs font-medium text-blue-700 hover:text-blue-800 hover:underline whitespace-nowrap"
        >
          Download QR Pass
        </a>
      )}
    </div>
  );
}
