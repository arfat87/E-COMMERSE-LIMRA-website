import React, { useCallback, useEffect, useState } from 'react';
import { MISSING_ITEM_PLACEHOLDER_URL, type MediaLibraryAsset } from '@limra/shared';
import { FolderOpen, Image as ImageIcon, Trash2, Upload, X } from 'lucide-react';
import { apiDelete, apiGet, apiPost } from '../../core/api-client.js';
import { compressImageForUpload } from '../../core/image-compress.js';

export type MediaFolder = 'logo' | 'hero' | 'menu' | 'blog' | 'gallery' | 'general';

export interface AdminMediaPickerModalProps {
  open: boolean;
  folder?: MediaFolder;
  onClose: () => void;
  onSelect: (url: string) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminMediaPickerModal({
  open,
  folder = 'general',
  onClose,
  onSelect,
  onToast,
}: AdminMediaPickerModalProps): React.ReactElement | null {
  const [assets, setAssets] = useState<MediaLibraryAsset[]>([]);
  const [filterFolder, setFilterFolder] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiGet<MediaLibraryAsset[]>('/api/cms/media', {
        query: filterFolder === 'all' ? undefined : { folder: filterFolder },
      });
      if (Array.isArray(list)) setAssets(list);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load media library.', 'error');
    } finally {
      setLoading(false);
    }
  }, [filterFolder, onToast]);

  useEffect(() => {
    if (open) void loadAssets();
  }, [open, loadAssets]);

  if (!open) return null;

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const compressed = await compressImageForUpload(file, {
        maxWidth: folder === 'logo' ? 512 : 1600,
        maxHeight: folder === 'logo' ? 512 : 1200,
        maxBytes: 340 * 1024,
      });
      const res = await apiPost<{ url: string }>('/api/upload', {
        image: compressed.dataUrl,
        filename: compressed.filename,
        folder,
      });
      if (res?.url) {
        onToast(`Uploaded ${compressed.filename} (${compressed.sizeKB} KB)`, 'success');
        onSelect(res.url);
        onClose();
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteAsset = async (asset: MediaLibraryAsset) => {
    if (asset.id.startsWith('preset-')) return;
    if (!window.confirm(`Remove "${asset.filename}" from media library?`)) return;
    try {
      await apiDelete('/api/cms/media', { body: { id: asset.id } });
      onToast('Removed from media library.', 'info');
      await loadAssets();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  return (
    <div className="fixed inset-0 z-[80] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[85vh] bg-white rounded-3xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-[#0c831f]" />
            <h3 className="text-sm font-extrabold text-slate-900">
              LIMRA Media Library &amp; Auto-Compress Uploader
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5 text-xs">
            {['all', 'logo', 'hero', 'menu', 'blog', 'gallery'].map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilterFolder(f)}
                className={`px-3 py-1 rounded-full font-bold capitalize cursor-pointer transition-colors ${
                  filterFolder === f
                    ? 'bg-[#0c831f] text-white'
                    : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {f}
              </button>
            ))}
          </div>

          <label className="px-3.5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors">
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Compressing & Uploading…' : 'Upload New Photo'}
            <input
              type="file"
              accept="image/*"
              disabled={uploading}
              onChange={(e) => {
                void handleUpload(e.target.files?.[0]);
                e.target.value = '';
              }}
              className="hidden"
            />
          </label>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <p className="text-xs text-slate-500 text-center py-8">Loading media assets…</p>
          ) : assets.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-8">
              No images in this folder yet. Click &ldquo;Upload New Photo&rdquo; above.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {assets.map((asset) => (
                <div
                  key={asset.id}
                  className="rounded-2xl border border-slate-200 overflow-hidden bg-white hover:border-[#0c831f] transition-colors flex flex-col"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(asset.url);
                      onClose();
                    }}
                    className="aspect-[4/3] bg-slate-100 overflow-hidden cursor-pointer block w-full"
                  >
                    <img
                      src={asset.url}
                      alt={asset.filename}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <div className="p-2 flex items-center justify-between gap-1 text-[11px]">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800 truncate">{asset.filename}</p>
                      <p className="text-[10px] text-slate-400 uppercase">
                        {asset.folder} · {asset.size_kb} KB
                      </p>
                    </div>
                    {!asset.id.startsWith('preset-') && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteAsset(asset)}
                        className="p-1 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                        title="Remove from library"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface AdminImageFieldProps {
  label: string;
  value: string;
  folder: MediaFolder;
  placeholder?: string;
  onChange: (nextUrl: string) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminImageField({
  label,
  value,
  folder,
  placeholder = MISSING_ITEM_PLACEHOLDER_URL,
  onChange,
  onToast,
}: AdminImageFieldProps): React.ReactElement {
  const [uploading, setUploading] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);

  const handleDirectUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const compressed = await compressImageForUpload(file, {
        maxWidth: folder === 'logo' ? 512 : 1600,
        maxHeight: folder === 'logo' ? 512 : 1200,
        maxBytes: 340 * 1024,
      });
      const res = await apiPost<{ url: string }>('/api/upload', {
        image: compressed.dataUrl,
        filename: compressed.filename,
        folder,
      });
      if (res?.url) {
        onChange(res.url);
        onToast(`${label} uploaded (${compressed.sizeKB} KB).`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-bold text-slate-700">{label}</label>
      <div className="flex items-center gap-2.5">
        <div className="w-12 h-12 rounded-xl border border-slate-200 bg-slate-100 overflow-hidden shrink-0">
          <img
            src={value || placeholder}
            alt={label}
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).src = MISSING_ITEM_PLACEHOLDER_URL;
            }}
            className="w-full h-full object-cover"
          />
        </div>
        <div className="flex-1 min-w-0 space-y-1.5">
          <input
            type="text"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="w-full px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:border-[#0c831f]"
          />
          <div className="flex flex-wrap gap-1.5">
            <label className="px-2.5 py-1 rounded-lg bg-[#f0fdf4] border border-emerald-200 text-[#0c831f] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer hover:bg-emerald-100/70 transition-colors">
              <Upload className="w-3 h-3" />
              {uploading ? 'Uploading…' : 'Upload Photo'}
              <input
                type="file"
                accept="image/*"
                disabled={uploading}
                onChange={(e) => {
                  void handleDirectUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={() => setLibraryOpen(true)}
              className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              Library
            </button>
          </div>
        </div>
      </div>

      <AdminMediaPickerModal
        open={libraryOpen}
        folder={folder}
        onClose={() => setLibraryOpen(false)}
        onSelect={(url) => onChange(url)}
        onToast={onToast}
      />
    </div>
  );
}
