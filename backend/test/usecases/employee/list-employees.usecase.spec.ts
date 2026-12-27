import { ListEmployeesByGradeUsecase } from "application/usecases/employee/list-employees-by-grade.usecase";
import { ListEmployeesByOpenStatusUsecase } from "application/usecases/employee/list-employees-by-open-status.usecase";
import { ListEmployeesByRegisteredDateRangeUsecase } from "application/usecases/employee/list-employees-by-registered-date-range.usecase";
import { ListEmployeesByRegisteredDateUsecase } from "application/usecases/employee/list-employees-by-registered-date.usecase";
import { ListEmployeesByWorkAreaUsecase } from "application/usecases/employee/list-employees-by-work-area.usecase";
import { ListEmployeesOpenToNextWorkUsecase } from "application/usecases/employee/list-employees-open-to-next-work.usecase";
import { ListEmployeesUsecase } from "application/usecases/employee/list-employees.usecase";
import type { EmployeeEntity } from "domain/entities/employee.entity";
import type { IEmployeeRepository } from "domain/repositories/employee.repository.interface";
import { EmployeeFactory, MockEmployeeRepository } from "../../utils";

describe("employee list use cases", () => {
    const branchId = "org-1";
    let repository: IEmployeeRepository;
    let employees: EmployeeEntity[];

    beforeEach(() => {
        repository = new MockEmployeeRepository();
        employees = [
            EmployeeFactory.create({ id: 2, name: "두 번째 직원" }),
            EmployeeFactory.create({ id: 1, name: "첫 번째 직원" }),
        ];
    });

    it("lists employees for the requested branch in repository order", async () => {
        const findAll = jest.spyOn(repository, "findAll").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesUsecase(repository);

        await expect(usecase.execute(branchId)).resolves.toStrictEqual(employees);
        expect(findAll.mock.calls).toEqual([[branchId]]);
    });

    it("returns an empty employee list when the repository returns no employees", async () => {
        const findAll = jest.spyOn(repository, "findAll").mockResolvedValue([]);
        const usecase = new ListEmployeesUsecase(repository);

        await expect(usecase.execute(branchId)).resolves.toEqual([]);
        expect(findAll.mock.calls).toEqual([[branchId]]);
    });

    it("forwards the branch and grade and returns the repository order", async () => {
        const grade = "프리미엄";
        const findByGrade = jest.spyOn(repository, "findByGrade").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesByGradeUsecase(repository);

        await expect(usecase.execute(branchId, grade)).resolves.toStrictEqual(employees);
        expect(findByGrade.mock.calls).toEqual([[branchId, grade]]);
    });

    it.each([true, false])("forwards the branch and open status %s and returns the repository order", async (openToNextWork) => {
        const findByOpenToNextWork = jest.spyOn(repository, "findByOpenToNextWork").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesByOpenStatusUsecase(repository);

        await expect(usecase.execute(branchId, openToNextWork)).resolves.toStrictEqual(employees);
        expect(findByOpenToNextWork.mock.calls).toEqual([[branchId, openToNextWork]]);
    });

    it("forwards the branch and registered date and returns the repository order", async () => {
        const date = new Date("2024-02-29T03:30:00.000Z");
        const findByRegisteredDate = jest.spyOn(repository, "findByRegisteredDate").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesByRegisteredDateUsecase(repository);

        await expect(usecase.execute(branchId, date)).resolves.toStrictEqual(employees);
        expect(findByRegisteredDate.mock.calls).toEqual([[branchId, date]]);
    });

    it("forwards the branch and both registered date bounds in order and returns the repository order", async () => {
        const start = new Date("2024-01-31T03:00:00.000Z");
        const end = new Date("2024-02-29T09:00:00.000Z");
        const findByRegisteredDateRange = jest.spyOn(repository, "findByRegisteredDateRange").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesByRegisteredDateRangeUsecase(repository);

        await expect(usecase.execute(branchId, start, end)).resolves.toStrictEqual(employees);
        expect(findByRegisteredDateRange.mock.calls).toEqual([[branchId, start, end]]);
    });

    it("forwards the branch and work area and returns the repository order", async () => {
        const workArea = "인천 연수구";
        const findByWorkArea = jest.spyOn(repository, "findByWorkArea").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesByWorkAreaUsecase(repository);

        await expect(usecase.execute(branchId, workArea)).resolves.toStrictEqual(employees);
        expect(findByWorkArea.mock.calls).toEqual([[branchId, workArea]]);
    });

    it("lists employees open to next work for the requested branch in repository order", async () => {
        const findAllOpenToNextWork = jest.spyOn(repository, "findAllOpenToNextWork").mockResolvedValue([...employees]);
        const usecase = new ListEmployeesOpenToNextWorkUsecase(repository);

        await expect(usecase.execute(branchId)).resolves.toStrictEqual(employees);
        expect(findAllOpenToNextWork.mock.calls).toEqual([[branchId]]);
    });
});
