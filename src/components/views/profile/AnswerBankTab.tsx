import { useCallback, useEffect, useState } from 'react';
import { Copy, Check, Plus, Search, Trash2, Pencil } from 'lucide-react';
import type { AnswerBankCategory, AnswerBankRecord } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const CATEGORIES: Array<{ value: 'all' | AnswerBankCategory; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'notice_period', label: 'Notice Period' },
  { value: 'why_company', label: 'Why Company' },
  { value: 'strengths', label: 'Strengths' },
  { value: 'visa_status', label: 'Visa Status' },
  { value: 'salary', label: 'Salary' },
  { value: 'behavioral', label: 'Behavioral' },
  { value: 'custom', label: 'Custom' },
];

export function AnswerBankTab() {
  const [entries, setEntries] = useState<AnswerBankRecord[]>([]);
  const [category, setCategory] = useState<'all' | AnswerBankCategory>('all');
  const [search, setSearch] = useState('');
  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [question, setQuestion] = useState('');
  const [entryCategory, setEntryCategory] = useState<AnswerBankCategory>('custom');
  const [answer, setAnswer] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const loadEntries = useCallback(async () => {
    const res = await ipcClient.invoke('answerBank:list', {
      category,
      search,
    });
    setEntries(res.entries);
  }, [category, search]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const resetForm = () => {
    setEditingId(null);
    setQuestion('');
    setEntryCategory('custom');
    setAnswer('');
    setTagsText('');
    setShowEditor(false);
  };

  const handleSave = async () => {
    if (!question.trim() || !answer.trim()) return;
    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    if (editingId !== null) {
      await ipcClient.invoke('answerBank:update', {
        id: editingId,
        patch: { question, category: entryCategory, answer, tags },
      });
    } else {
      await ipcClient.invoke('answerBank:create', {
        question,
        category: entryCategory,
        answer,
        tags,
      });
    }
    resetForm();
    await loadEntries();
  };

  const handleEdit = (item: AnswerBankRecord) => {
    setEditingId(item.id);
    setQuestion(item.question);
    setEntryCategory(item.category);
    setAnswer(item.answer);
    setTagsText(item.tags.join(', '));
    setShowEditor(true);
  };

  const handleDelete = async (id: number) => {
    await ipcClient.invoke('answerBank:delete', { id });
    await loadEntries();
  };

  const handleCopy = async (item: AnswerBankRecord) => {
    await navigator.clipboard.writeText(item.answer);
    setCopiedId(item.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-2.5" />
          <Input
            aria-label="Search answer bank"
            placeholder="Search questions, templates, tags..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
          />
        </div>
        <Button
          variant="accent"
          size="sm"
          onClick={() => {
            resetForm();
            setShowEditor(true);
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          Add Answer Template
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--secondary)] rounded-md w-fit">
        {CATEGORIES.map((c) => (
          <button
            key={c.value}
            type="button"
            onClick={() => setCategory(c.value)}
            className={cn(
              'px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap',
              category === c.value
                ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            )}
          >
            {c.label}
          </button>
        ))}
      </div>

      {showEditor && (
        <Card>
          <CardHeader>
            <CardTitle>{editingId ? 'Edit Answer Entry' : 'New Reusable Answer'}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="ab-question">Application Question</Label>
                <Input
                  id="ab-question"
                  placeholder="e.g., What is your notice period?"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ab-category">Category</Label>
                <Select
                  id="ab-category"
                  value={entryCategory}
                  onChange={(e) => setEntryCategory(e.target.value as AnswerBankCategory)}
                >
                  {CATEGORIES.filter((c) => c.value !== 'all').map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ab-answer">Reusable Answer / Template</Label>
              <Textarea
                id="ab-answer"
                rows={4}
                placeholder="Write a truthful, reusable answer. You can use placeholders like {{company}} or {{role_title}}."
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ab-tags">Keywords / Tags (comma-separated)</Label>
              <Input
                id="ab-tags"
                placeholder="notice, availability, start date"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" onClick={resetForm}>
                Cancel
              </Button>
              <Button variant="accent" size="sm" onClick={handleSave}>
                {editingId ? 'Update Entry' : 'Save Entry'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {entries.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--muted-foreground)]">
            No reusable answers match your filter. Add a new template above to grow your Answer
            Bank.
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {entries.map((item) => (
            <Card key={item.id}>
              <CardContent className="p-5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <h4 className="text-sm font-semibold leading-snug">{item.question}</h4>
                    <div className="text-xs text-[var(--muted-foreground)] flex items-center gap-1.5 flex-wrap">
                      <span className="capitalize">{item.category.replace('_', ' ')}</span>
                      {item.tags.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{item.tags.join(', ')}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Copy answer for ${item.question}`}
                      onClick={() => handleCopy(item)}
                    >
                      {copiedId === item.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit answer for ${item.question}`}
                      onClick={() => handleEdit(item)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete answer for ${item.question}`}
                      onClick={() => handleDelete(item.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-[var(--foreground)] leading-relaxed whitespace-pre-wrap border-t border-[var(--border)] pt-3">
                  {item.answer}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
