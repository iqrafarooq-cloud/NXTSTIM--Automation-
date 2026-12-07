# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Add Patient Button" folder (testcase_id 5335-5360).
# The happy-path create flow is already covered by Patient_lifecycle_Admin
# .feature's "admin can create new patient record" — this file adds
# validation and the optional-field combinations the Testiny export called
# out individually.
#
# CORRECTION (confirmed live, 2026-08-18): the sheet's guessed phone
# expectedMessage ("valid") doesn't match the app's real wording — an
# invalid/too-short phone number shows "Phone number must contain at least 7
# digits" (a react-tel-input widget error, not the MUI "Please enter a valid
# ..." pattern the other fields use). Corrected to "digits" below.
Feature: Patient Add Patient Form Validation

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario Outline: Verify that submitting the Add Patient form with an invalid <field> shows a validation error
        When the admin starts Add Patient Flow
        And the admin fills the Add Patient form with "<value>" in the "<field>" field
        And the admin submit the form with correct data
        Then a validation message containing "<expectedMessage>" should be shown

        Examples:
            | field  | value         | expectedMessage    |
            | email  | invalid-email | valid email        |
            | phone  | 123           | digits             |
            | weight | xyz           | valid weight       |

    @Smoke
    Scenario Outline: Verify that the height feet/inches fields reject out-of-range values
        When the admin starts Add Patient Flow
        And the admin fills the Add Patient form with "<value>" in the "<field>" field
        And the admin submit the form with correct data
        Then a validation message should be shown

        Examples:
            | field        | value |
            | heightFeet   | -1    |
            | heightFeet   | 10    |
            | heightInches | -1    |
            | heightInches | 12    |

    @Smoke
    Scenario: Verify that a future Date of Birth is rejected
        When the admin starts Add Patient Flow
        And the admin fills the Add Patient form with a Date of Birth 365 days in the future
        And the admin submit the form with correct data
        Then a validation message should be shown

    @Smoke
    Scenario: Verify that a past Start Date is rejected
        When the admin starts Add Patient Flow
        And the admin fills the Add Patient form with a Start Date 30 days in the past
        And the admin submit the form with correct data
        Then a validation message should be shown

    @Smoke
    Scenario: Verify that leaving a required field empty blocks submission with a validation message
        When the admin starts Add Patient Flow
        And the admin fills the Add Patient form with "" in the "email" field
        And the admin submit the form with correct data
        Then a validation message containing "required" should be shown

    @Smoke @Review
    Scenario Outline: Verify that the <dropdown> field offers the expected options
        When the admin starts Add Patient Flow
        Then the Add Patient form's "<dropdown>" dropdown should offer options including "<expectedOption>"

        Examples:
            | dropdown | expectedOption |
            | Gender   | Female         |
            | Language | English        |

    @Smoke
    Scenario Outline: Verify that the Add Patient form submits successfully when only <optionalField> is filled among optional fields
        When the admin starts Add Patient Flow
        And the admin submits the Add Patient form with only "<optionalField>" filled among the optional fields
        Then a New patient should be visible in the table

        Examples:
            | optionalField |
            | height        |
            | weight        |
            | language      |
            | insurance     |

    @Smoke
    Scenario: Verify that the Add Patient form submits successfully with every optional field left blank
        When the admin starts Add Patient Flow
        And the admin submits the Add Patient form with no optional fields filled
        Then a New patient should be visible in the table

    # "Submits successfully with every optional field filled" (testcase 5358)
    # is not repeated as its own scenario here — it's exactly
    # Patient_lifecycle_Admin.feature's existing "admin can create new
    # patient record" scenario (fillPatientForm() fills every optional field
    # by default), so porting it again would be a verbatim duplicate.
