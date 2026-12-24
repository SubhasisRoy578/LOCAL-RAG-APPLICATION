import { useState } from 'react';
import type { FormEvent } from 'react';
import { useApp } from '@/context/AppContext';
import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea, useFieldId } from '@/components/ui/FormControls';
import type { Workspace } from '@/types';

interface CreateWorkspaceFormProps {
  /** When set, the form edits this workspace instead of creating a new one. */
  workspace?: Workspace;
  onCreated?: (workspace: Workspace) => void;
  onCancel?: () => void;
}

const NAME_LIMIT = 60;
const DESCRIPTION_LIMIT = 280;

export function CreateWorkspaceForm({
  workspace,
  onCreated,
  onCancel,
}: CreateWorkspaceFormProps) {
  const { workspaces, addWorkspace, updateWorkspace } = useApp();
  const [name, setName] = useState(workspace?.name ?? '');
  const [description, setDescription] = useState(workspace?.description ?? '');
  const [error, setError] = useState('');
  const nameId = useFieldId('workspace-name');
  const descriptionId = useFieldId('workspace-description');
  const isEditing = workspace !== undefined;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();

    if (!trimmedName) {
      setError('Enter a workspace name.');
      return;
    }
    if (trimmedName.length > NAME_LIMIT) {
      setError(`Use ${NAME_LIMIT} characters or fewer.`);
      return;
    }
    const duplicate = workspaces.some(
      (item) =>
        item.id !== workspace?.id &&
        item.name.toLowerCase() === trimmedName.toLowerCase(),
    );
    if (duplicate) {
      setError('A workspace with this name already exists.');
      return;
    }

    setError('');
    if (workspace) {
      updateWorkspace(workspace.id, { name: trimmedName, description });
      onCreated?.({
        ...workspace,
        name: trimmedName,
        description: description.trim(),
        updatedAt: new Date().toISOString(),
      });
      return;
    }
    const created = addWorkspace(trimmedName, description);
    setName('');
    setDescription('');
    onCreated?.(created);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <Field label="Workspace name" htmlFor={nameId} error={error}>
        <Input
          id={nameId}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (error) setError('');
          }}
          placeholder="e.g. Product manuals"
          maxLength={NAME_LIMIT + 10}
          autoFocus
          aria-invalid={error ? true : undefined}
        />
      </Field>

      <Field
        label="Description"
        htmlFor={descriptionId}
        hint={`Optional. ${DESCRIPTION_LIMIT - description.length} characters left.`}
      >
        <Textarea
          id={descriptionId}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="What documents belong in this workspace?"
          rows={3}
          maxLength={DESCRIPTION_LIMIT}
        />
      </Field>

      <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit">{isEditing ? 'Save changes' : 'Create workspace'}</Button>
      </div>
    </form>
  );
}
