import { z } from 'zod'
import { handle, noArgs } from './ipc'
import {
  createProjectSchema,
  deleteReasonSchema,
  employeeInputSchema,
  paymentInputSchema,
  planPeriodSchema,
  planTargetInputsSchema,
  projectIdSchema,
  updateEmployeeInputSchema,
  updatePaymentInputSchema,
  uuidSchema
} from '../shared/ipc-schemas'
import * as projects from './projects'

export const registerProjectHandlers = (): void => {
  handle('projects:hydrate', noArgs, () => projects.hydrate())

  handle('projects:create', z.tuple([createProjectSchema]), (_e, input) =>
    projects.createProject(input)
  )

  handle('projects:addPayment', z.tuple([projectIdSchema, paymentInputSchema]), (_e, pid, input) =>
    projects.addPayment(String(pid), input)
  )

  handle(
    'projects:updatePayment',
    z.tuple([uuidSchema, updatePaymentInputSchema]),
    (_e, id, input) => projects.updatePayment(id, input)
  )

  handle('projects:deletePayment', z.tuple([uuidSchema, deleteReasonSchema]), (_e, id, input) =>
    projects.deletePayment(id, input)
  )

  handle(
    'projects:addEmployee',
    z.tuple([projectIdSchema, employeeInputSchema]),
    (_e, pid, input) => projects.addEmployee(String(pid), input)
  )

  handle(
    'projects:updateEmployee',
    z.tuple([uuidSchema, updateEmployeeInputSchema]),
    (_e, id, input) => projects.updateEmployee(id, input)
  )

  handle('projects:deleteEmployee', z.tuple([uuidSchema, deleteReasonSchema]), (_e, id, input) =>
    projects.deleteEmployee(id, input)
  )

  handle(
    'projects:savePlanTargets',
    z.tuple([projectIdSchema, planPeriodSchema, planTargetInputsSchema]),
    (_e, pid, period, inputs) => projects.savePlanTargets(String(pid), period, inputs)
  )
}
