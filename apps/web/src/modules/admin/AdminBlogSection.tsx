import React, { useCallback, useEffect, useState } from 'react';
import { MISSING_ITEM_PLACEHOLDER_URL, type BlogPostRecord } from '@limra/shared';
import { FileText, Pin, Plus, Save, Trash2 } from 'lucide-react';
import { apiDelete, apiGet, apiPost } from '../../core/api-client.js';
import { AdminImageField } from './AdminMediaPickerModal.js';

export interface AdminBlogSectionProps {
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminBlogSection({ onToast }: AdminBlogSectionProps): React.ReactElement {
  const [posts, setPosts] = useState<BlogPostRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [category, setCategory] = useState<BlogPostRecord['category']>('letter');
  const [authorName, setAuthorName] = useState('LIMRA Kitchen');
  const [coverImage, setCoverImage] = useState<string>(MISSING_ITEM_PLACEHOLDER_URL);
  const [excerpt, setExcerpt] = useState('');
  const [content, setContent] = useState('');
  const [isPinned, setIsPinned] = useState(false);
  const [published, setPublished] = useState(true);

  const loadPosts = useCallback(async () => {
    setLoading(true);
    try {
      const list = await apiGet<BlogPostRecord[]>('/api/cms/posts', {
        query: { includeDrafts: 'true' },
      });
      if (Array.isArray(list)) setPosts(list);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load blog posts.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setSubtitle('');
    setCategory('letter');
    setAuthorName('LIMRA Kitchen');
    setCoverImage(MISSING_ITEM_PLACEHOLDER_URL);
    setExcerpt('');
    setContent('');
    setIsPinned(false);
    setPublished(true);
  };

  const handleEdit = (post: BlogPostRecord) => {
    setEditingId(post.id);
    setTitle(post.title);
    setSubtitle(post.subtitle || '');
    setCategory(post.category || 'story');
    setAuthorName(post.author_name || 'LIMRA Kitchen');
    setCoverImage(post.cover_image_url || MISSING_ITEM_PLACEHOLDER_URL);
    setExcerpt(post.excerpt || '');
    setContent(post.content || '');
    setIsPinned(Boolean(post.is_pinned));
    setPublished(post.published !== false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      onToast('Enter a post title and content body.', 'error');
      return;
    }
    setSaving(true);
    try {
      await apiPost('/api/cms/posts', {
        ...(editingId ? { id: editingId } : {}),
        title: title.trim(),
        subtitle: subtitle.trim(),
        category,
        author_name: authorName.trim() || 'LIMRA Kitchen',
        cover_image_url: coverImage.trim() || MISSING_ITEM_PLACEHOLDER_URL,
        excerpt: excerpt.trim(),
        content: content.trim(),
        is_pinned: isPinned,
        published,
      });
      onToast(editingId ? 'Post updated live!' : 'New blog / letter published!', 'success');
      resetForm();
      await loadPosts();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save post.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (post: BlogPostRecord) => {
    if (!window.confirm(`Delete "${post.title}" permanently?`)) return;
    try {
      await apiDelete('/api/cms/posts', { body: { id: post.id } });
      onToast('Post deleted.', 'info');
      if (editingId === post.id) resetForm();
      await loadPosts();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleSave}
        className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#0c831f]" />
              {editingId ? 'Edit Blog Post / Chef Letter' : 'Publish Blog Post, Chef Letter or Festival Offer'}
            </h3>
            <p className="text-xs text-slate-500">
              Published posts appear live in the Website Stories &amp; Letters section.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="px-3 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 font-bold cursor-pointer"
              >
                Cancel Edit
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {editingId ? <Save className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {saving ? 'Saving…' : editingId ? 'Update Post' : 'Publish Post'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label className="block font-bold text-slate-700 mb-1">Title</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Eid Special Mutton Dum Biryani — Chef's Note"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">Type / Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as BlogPostRecord['category'])}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold focus:outline-none focus:border-[#0c831f]"
            >
              <option value="letter">Chef&apos;s Letter</option>
              <option value="story">Restaurant Story</option>
              <option value="blog">Blog / Recipe Article</option>
              <option value="offer">Festival Offer</option>
              <option value="news">Announcement / News</option>
            </select>
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">Subtitle (optional)</label>
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="Short kicker line"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">Author Name</label>
            <input
              type="text"
              value={authorName}
              onChange={(e) => setAuthorName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-700 mb-1">Short Card Excerpt</label>
            <input
              type="text"
              value={excerpt}
              onChange={(e) => setExcerpt(e.target.value)}
              placeholder="1–2 line summary (auto-generated if blank)"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
        </div>

        <AdminImageField
          label="Cover Photo"
          value={coverImage}
          folder="blog"
          placeholder={MISSING_ITEM_PLACEHOLDER_URL}
          onChange={setCoverImage}
          onToast={onToast}
        />

        <div>
          <label className="block font-bold text-slate-700 mb-1">Full Letter / Article Content</label>
          <textarea
            rows={6}
            required
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Write your full message, blog post, or announcement..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 leading-relaxed focus:outline-none focus:border-[#0c831f]"
          />
        </div>

        <div className="flex flex-wrap gap-5 font-bold text-slate-800">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={published}
              onChange={(e) => setPublished(e.target.checked)}
              className="accent-[#0c831f]"
            />
            Published (Visible on Website)
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isPinned}
              onChange={(e) => setIsPinned(e.target.checked)}
              className="accent-[#0c831f]"
            />
            Pin to Top
          </label>
        </div>
      </form>

      {/* Posts List */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
          All Blog Posts &amp; Letters ({posts.length})
        </h4>
        {loading ? (
          <p className="text-xs text-slate-500 py-4">Loading posts…</p>
        ) : posts.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">
            No posts yet. Publish your first Chef&apos;s Letter, Blog Article, or Festival Offer above!
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {posts.map((p) => (
              <div
                key={p.id}
                className="rounded-2xl border border-slate-200 p-3 flex gap-3 items-start bg-slate-50"
              >
                <img
                  src={p.cover_image_url || MISSING_ITEM_PLACEHOLDER_URL}
                  alt={p.title}
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).src = MISSING_ITEM_PLACEHOLDER_URL;
                  }}
                  className="w-20 h-20 rounded-xl object-cover shrink-0 bg-slate-200 border border-slate-200"
                />
                <div className="min-w-0 flex-1 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-full bg-[#f0fdf4] border border-emerald-200 text-[#0c831f] text-[10px] font-extrabold uppercase">
                      {p.category}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        p.published ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {p.published ? 'Published' : 'Draft'}
                    </span>
                    {p.is_pinned && <Pin className="w-3 h-3 text-[#0c831f]" />}
                  </div>
                  <p className="font-extrabold text-slate-900 line-clamp-1">{p.title}</p>
                  <p className="text-[11px] text-slate-500 line-clamp-2">{p.excerpt || p.content}</p>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleEdit(p)}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p)}
                      className="px-2 py-1 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
