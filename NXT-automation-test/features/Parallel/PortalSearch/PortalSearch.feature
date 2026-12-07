
Feature: Portal Search

    Background:
        Given that the admin is logged in to the portal

    @Smoke
    Scenario Outline: Verify that the admin can choose every Search By field of the <surface> search
        When the admin opens the "<surface>" search
        Then the Search By dropdown should open on "<default>" and offer "<fields>", each one taking effect

        Examples:
            | surface                      | default            | fields                                                                                                        |
            | Patients                     | Username           | Username, Patient ID, Clinic ID, First Name, Last Name, Phone Number, DOB                                     |
            | Monitoring                   | Username           | Username, Patient ID, First Name, Last Name, Email, Phone Number, Primary Diagnosis, Secondary Diagnosis, DOB |
            | Clinics                      | ID                 | ID, Clinic Name, Street Address, City, State, Zip Code                                                        |
            | Users                        | User ID            | User ID, Username, First Name, Last Name, Email, Phone Number, Onboarding Date                                |
            | Invoices                     | Clinic ID          | Clinic ID, Clinic Name, Invoice Type                                                                          |
            | Report > Patient Data        | Username           | Username, Patient ID                                                                                          |
            | Report > Codes Progress      | Clinic ID          | Clinic ID, Username, Phone Number, Clinic Name                                                                |
            | Report > Patient Monitoring  | Clinic ID          | Clinic ID, Phone Number, Clinic Name                                                                          |
            | Report > Clinic Monthly Goal | Clinic ID          | Clinic ID, Clinic Name                                                                                        |
            | Report > Mass Data           | Clinic Name        | Clinic Name, Username, Patient ID, Phone Number                                                               |
            | Report > Time Tracking       | Patient ID         | Patient ID, Patient Name                                                                                      |
            | Clinic > Supervisor          | ID                 | ID, First Name, Last Name, Email, Phone No., Onboarding Date                                                  |
            | Clinic > Nurses              | ID                 | ID, First Name, Last Name, Email, Phone No., Onboarding Date                                                  |
            | Clinic > Patient Tags        | ID                 | ID, Tag Name, Date Created                                                                                    |
            | Clinic > File Vault          | File Name          | File Name, File Type                                                                                          |
            | Clinic > Billing > Payments  | Linked Invoice     | Linked Invoice                                                                                                |
            | Patient > Forms              | Form Name          | Form Name, Date Uploaded                                                                                      |
            | Patient > Communications     | Communication Type | Communication Type, Billable Service, Ticket Number, Communication Date, Date Uploaded                        |
            | Patient > Past Programs      | Primary Diagnosis  | Primary Diagnosis, Secondary Diagnosis                                                                        |
            | Patient > File Vault         | File Name          | File Name, File Type                                                                                          |
            | Patient > Patient Tags       | ID                 | ID, Tag Name, Date Created                                                                                    |
            | User > Communication         | Communication Type | Communication Type, Billable Service, Clinic ID, Patient Name, Patient ID, Date Uploaded                      |
            | User > Login History         | User ID            | User ID, Country                                                                                              |

    @Smoke
    Scenario Outline: Verify that the admin can search the <surface> search by every Search By field
        When the admin opens the "<surface>" search
        And the admin searches by every Search By field
        Then every Search By field search should find its reference record and only matching records

        Examples:
            | surface                      |
            | Patients                     |
            | Monitoring                   |
            | Clinics                      |
            | Users                        |
            | Invoices                     |
            | Report > Patient Data        |
            | Report > Codes Progress      |
            | Report > Patient Monitoring  |
            | Report > Clinic Monthly Goal |
            | Report > Mass Data           |
            | Report > Time Tracking       |
            | Clinic > Supervisor          |
            | Clinic > Nurses              |
            | Clinic > Patient Tags        |
            | Clinic > File Vault          |
            | Clinic > Billing > Payments  |
            | Patient > Forms              |
            | Patient > Communications     |
            | Patient > Past Programs      |
            | Patient > File Vault         |
            | Patient > Patient Tags       |
            | User > Communication         |
            | User > Login History         |

    @Smoke
    Scenario Outline: Verify that the admin can search the <surface> search by <field> with special characters
        When the admin opens the "<surface>" search
        And the admin searches by "<field>" for each of these special characters:
            | term                    |
            | !                       |
            | @                       |
            | #                       |
            | $                       |
            | %                       |
            | ^                       |
            | &                       |
            | *                       |
            | (                       |
            | )                       |
            | _                       |
            | -                       |
            | +                       |
            | =                       |
            | ?                       |
            | /                       |
            | .                       |
            | ,                       |
            | "                       |
            | :                       |
            | ;                       |
            | '                       |
            | {                       |
            | }                       |
            | [                       |
            | ]                       |
            | <                       |
            | >                       |
            | ~                       |
            | `                       |
            | \|                      |
            | \\                      |
            | !@#$%^&*()_-+=?/.,":{}~ |
        Then every special character should be searched as literal text without an error

        Examples:
            | surface                      | field              |
            | Patients                     | Username           |
            | Monitoring                   | Email              |
            | Clinics                      | Clinic Name        |
            | Users                        | Email              |
            | Invoices                     | Clinic Name        |
            | Roles                        | Role Name          |
            | Report > Patient Data        | Username           |
            | Report > Codes Progress      | Username           |
            | Report > Patient Monitoring  | Clinic Name        |
            | Report > Clinic Monthly Goal | Clinic Name        |
            | Report > Mass Data           | Username           |
            | Report > Time Tracking       | Patient Name       |
            | Clinic > Supervisor          | Email              |
            | Clinic > Nurses              | Email              |
            | Clinic > Patient Tags        | Tag Name           |
            | Clinic > File Vault          | File Name          |
            | Clinic > Billing > Payments  | Linked Invoice     |
            | Patient > Forms              | Form Name          |
            | Patient > Communications     | Communication Type |
            | Patient > Past Programs      | Primary Diagnosis  |
            | Patient > File Vault         | File Name          |
            | Patient > Patient Tags       | Tag Name           |
            | User > Communication         | Patient Name       |
            | User > Login History         | Country            |

    @Smoke
    Scenario Outline: Verify that leading and trailing spaces do not change the <surface> search results
        When the admin opens the "<surface>" search
        And the admin searches by "<field>" with and without spaces around the value
        Then the spaces around the value should not change the results

        Examples:
            | surface                      | field              |
            | Patients                     | Last Name          |
            | Monitoring                   | Username           |
            | Clinics                      | Clinic Name        |
            | Users                        | Username           |
            | Invoices                     | Clinic Name        |
            | Roles                        | Role Name          |
            | Report > Patient Data        | Username           |
            | Report > Codes Progress      | Username           |
            | Report > Patient Monitoring  | Clinic Name        |
            | Report > Clinic Monthly Goal | Clinic Name        |
            | Report > Mass Data           | Username           |
            | Report > Time Tracking       | Patient Name       |
            | Clinic > Supervisor          | Email              |
            | Clinic > Nurses              | Email              |
            | Clinic > Patient Tags        | Tag Name           |
            | Clinic > File Vault          | File Name          |
            | Clinic > Billing > Payments  | Linked Invoice     |
            | Patient > Forms              | Form Name          |
            | Patient > Communications     | Communication Type |
            | Patient > Past Programs      | Primary Diagnosis  |
            | Patient > File Vault         | File Name          |
            | Patient > Patient Tags       | Tag Name           |
            | User > Communication         | Patient Name       |
            | User > Login History         | Country            |

    @Smoke
    Scenario Outline: Verify that a search of only spaces on the <surface> search behaves like an empty search
        When the admin opens the "<surface>" search
        And the admin replaces a narrowed search with only spaces
        Then the search should show what an empty search shows, without an error

        Examples:
            | surface                      |
            | Patients                     |
            | Monitoring                   |
            | Clinics                      |
            | Users                        |
            | Invoices                     |
            | Roles                        |
            | Report > Patient Data        |
            | Report > Codes Progress      |
            | Report > Patient Monitoring  |
            | Report > Clinic Monthly Goal |
            | Report > Mass Data           |
            | Report > Time Tracking       |
            | Clinic > Supervisor          |
            | Clinic > Nurses              |
            | Clinic > Patient Tags        |
            | Clinic > File Vault          |
            | Clinic > Billing > Payments  |
            | Patient > Forms              |
            | Patient > Communications     |
            | Patient > Past Programs      |
            | Patient > File Vault         |
            | Patient > Patient Tags       |
            | User > Communication         |
            | User > Login History         |
