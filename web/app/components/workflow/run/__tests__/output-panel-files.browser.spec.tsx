import type { FileResponse } from '@/types/workflow'
import { render } from 'vitest-browser-react'
import { TransferMethod } from '@/types/app'
import OutputPanel from '../output-panel'

type FileOutput = FileResponse & { dify_model_identity: '__dify__file__' }

const reportFile: FileOutput = {
  dify_model_identity: '__dify__file__',
  related_id: 'file-1',
  extension: 'pdf',
  filename: 'report.pdf',
  size: 128,
  mime_type: 'application/pdf',
  transfer_method: TransferMethod.local_file,
  type: 'document',
  url: 'https://example.com/report.pdf',
  upload_file_id: 'upload-1',
  remote_url: '',
}

const fileListToggleName = 'appLog.runDetail.fileListDetail'

it('lists files returned next to other outputs below the JSON editor', async () => {
  const screen = await render(
    <OutputPanel height={600} outputs={{ summary: 'Done', attachment: reportFile }} />,
  )

  await expect.element(screen.getByText('"summary"')).toBeVisible()
  await screen.getByRole('button', { name: fileListToggleName }).click()

  await expect.element(screen.getByText('attachment', { exact: true })).toBeVisible()
  await expect.element(screen.getByText('report.pdf', { exact: true })).toBeVisible()
})

it('does not repeat a file below the JSON editor when the panel already lists it', async () => {
  const screen = await render(<OutputPanel height={600} outputs={{ attachment: reportFile }} />)

  await expect.element(screen.getByText('"attachment"')).toBeVisible()
  await expect.element(screen.getByRole('button', { name: 'report.pdf' })).toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: fileListToggleName }))
    .not.toBeInTheDocument()
})
