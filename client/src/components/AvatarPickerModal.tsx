import { useRef, useState } from 'react';
import { Camera, Check, Sparkles, Upload, X } from 'lucide-react';
import { PRESET_AVATARS } from '../store';

interface AvatarPickerModalProps {
  currentAvatar?: string;
  onSelect: (avatarUrl: string) => void;
  onClose: () => void;
}

/**
 * 将用户上传的图片居中裁剪为 256×256 正方形并压缩为轻量 WebP/JPEG DataURL
 */
async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（JPG / PNG / WebP）');
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片解析失败'));
    el.src = dataUrl;
  });

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持画布裁剪');

  const minSide = Math.min(img.width, img.height);
  const sx = (img.width - minSide) / 2;
  const sy = (img.height - minSide) / 2;
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

  const webp = canvas.toDataURL('image/webp', 0.86);
  if (webp.startsWith('data:image/webp')) return webp;
  return canvas.toDataURL('image/jpeg', 0.86);
}

export function AvatarPickerModal({ currentAvatar, onSelect, onClose }: AvatarPickerModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selected, setSelected] = useState<string>(currentAvatar || PRESET_AVATARS[0].url);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setUploading(true);
    try {
      const compressed = await compressAvatarFile(file);
      setSelected(compressed);
    } catch (err: any) {
      setError(err?.message || '上传失败，请换一张图片重试');
    } finally {
      setUploading(false);
    }
  };

  const handleConfirm = () => {
    onSelect(selected);
    onClose();
  };

  return (
    <div
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="更换头像"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100001,
        background: 'rgba(6, 5, 12, 0.76)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px 16px 88px 16px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '420px',
          borderRadius: '20px',
          border: '1px solid rgba(212, 175, 55, 0.3)',
          background: 'linear-gradient(160deg, rgba(24, 20, 36, 0.98) 0%, rgba(12, 10, 18, 0.99) 100%)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
          color: '#f5efe6',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 18px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sparkles size={16} style={{ color: '#e8c468' }} />
            <span style={{ fontSize: '15px', fontWeight: 700, color: '#faf4e8' }}>更换星途头像</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            style={{
              width: '30px',
              height: '30px',
              borderRadius: '9px',
              border: '1px solid rgba(255,255,255,0.1)',
              background: 'rgba(255,255,255,0.04)',
              color: 'rgba(244,238,228,0.8)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Preview + Upload */}
        <div style={{ padding: '18px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div
              style={{
                width: '74px',
                height: '74px',
                borderRadius: '18px',
                overflow: 'hidden',
                border: '2px solid rgba(232, 196, 104, 0.72)',
                boxShadow: '0 8px 22px rgba(0,0,0,0.45)',
                flexShrink: 0,
                background: '#171324',
              }}
            >
              <img
                src={selected}
                alt="当前预览头像"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>

            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleFileChange}
                style={{ display: 'none' }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  padding: '9px 14px',
                  borderRadius: '11px',
                  border: '1px solid rgba(212, 175, 55, 0.42)',
                  background: 'rgba(212, 175, 55, 0.12)',
                  color: '#f5dc93',
                  fontSize: '13px',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                }}
              >
                {uploading ? <Camera size={14} /> : <Upload size={14} />}
                {uploading ? '处理中...' : '上传自定义头像'}
              </button>
              <span style={{ fontSize: '11px', color: 'rgba(235,226,212,0.52)' }}>
                自动居中裁剪为正方形，支持 JPG / PNG / WebP
              </span>
            </div>
          </div>

          {error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: '9px',
                background: 'rgba(239, 91, 91, 0.14)',
                border: '1px solid rgba(239, 91, 91, 0.34)',
                color: '#ff9c9c',
                fontSize: '12px',
              }}
            >
              {error}
            </div>
          )}

          {/* Preset Avatars Grid */}
          <div>
            <div style={{ fontSize: '12px', color: 'rgba(235,226,212,0.62)', marginBottom: '10px' }}>
              默认神秘卡通头像
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '10px',
              }}
            >
              {PRESET_AVATARS.map((item) => {
                const isActive = selected === item.url;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setError('');
                      setSelected(item.url);
                    }}
                    style={{
                      position: 'relative',
                      padding: '8px 6px',
                      borderRadius: '14px',
                      border: isActive
                        ? '1.5px solid #e8c468'
                        : '1px solid rgba(255,255,255,0.08)',
                      background: isActive
                        ? 'rgba(212, 175, 55, 0.14)'
                        : 'rgba(255,255,255,0.025)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      style={{
                        width: '62px',
                        height: '62px',
                        borderRadius: '14px',
                        overflow: 'hidden',
                        background: '#141024',
                      }}
                    >
                      <img
                        src={item.url}
                        alt={item.name}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                    </div>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: isActive ? 700 : 500,
                        color: isActive ? '#f6dc93' : 'rgba(235,226,212,0.75)',
                      }}
                    >
                      {item.name}
                    </span>
                    {isActive && (
                      <span
                        style={{
                          position: 'absolute',
                          top: '6px',
                          right: '6px',
                          width: '18px',
                          height: '18px',
                          borderRadius: '50%',
                          background: '#e8c468',
                          color: '#14101c',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Check size={11} strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div style={{ display: 'flex', gap: '10px', marginTop: '2px' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                flex: 1,
                padding: '10px',
                borderRadius: '11px',
                border: '1px solid rgba(255,255,255,0.12)',
                background: 'rgba(255,255,255,0.04)',
                color: 'rgba(244,238,228,0.8)',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              style={{
                flex: 1.4,
                padding: '10px',
                borderRadius: '11px',
                border: 'none',
                background: 'linear-gradient(135deg, #f3d586, #d4af37)',
                color: '#14101c',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              保存头像
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
