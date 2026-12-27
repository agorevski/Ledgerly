import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { newId } from '@/core/store'
import type { ISODate, Reminder } from '@/core/types'
import { Button, Checkbox, DatePicker, Dialog, TextArea, TextField } from '@/ui'
import { deleteReminder, saveReminder } from '../recurring/actions'

export function ReminderDialog({ item, date: initial, onClose }: { item?: Reminder; date: ISODate; onClose: () => void }) {
  const [title, setTitle] = useState(item?.title ?? '')
  const [date, setDate] = useState(item?.date ?? initial)
  const [notes, setNotes] = useState(item?.notes ?? '')
  const [done, setDone] = useState(item?.done ?? false)
  const [tried, setTried] = useState(false)
  const submit = () => {
    setTried(true)
    if (!title.trim()) return
    saveReminder({ id: item?.id ?? newId(), title: title.trim(), date, done, ...(notes.trim() ? { notes: notes.trim() } : {}) }, !item)
    onClose()
  }
  return (
    <Dialog
      open onClose={onClose} title={item ? 'Edit reminder' : 'New reminder'} size="sm" onSubmit={submit} closeOnBackdrop={false}
      footer={<>{item && <Button variant="danger-ghost" icon={<Trash2 size={16} />} onClick={() => { deleteReminder(item.id); onClose() }}>Delete</Button>}<span className="grow" /><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary">{item ? 'Save' : 'Add reminder'}</Button></>}
    >
      <div className="stack-sm">
        <TextField label="Title" value={title} onChange={setTitle} maxLength={120} placeholder="What should you remember?" error={tried && !title.trim() ? 'Enter a title.' : null} />
        <DatePicker label="Date" value={date} onChange={setDate} />
        <TextArea label="Notes" value={notes} onChange={setNotes} rows={2} />
        {item && <Checkbox label="Completed" checked={done} onChange={setDone} />}
      </div>
    </Dialog>
  )
}
