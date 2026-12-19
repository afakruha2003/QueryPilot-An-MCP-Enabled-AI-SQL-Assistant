import { createEmployee, deleteEmployee, listEmployees, resetEmployeePassword } from '../services/employees.js'

export async function list(_req, res) {
  res.json({ employees: await listEmployees() })
}

export async function create(req, res) {
  res.status(201).json({ employee: await createEmployee(req.account, req.body || {}) })
}

export async function resetPassword(req, res) {
  await resetEmployeePassword(req.account, req.params.id, req.body?.password)
  res.status(204).end()
}

export async function remove(req, res) {
  await deleteEmployee(req.account, req.params.id)
  res.status(204).end()
}
