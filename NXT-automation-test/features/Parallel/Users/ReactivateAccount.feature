Feature: Reactivate Account

    Background:
        Given that the admin is logged in and navigated to the Users Page

    # =========================================================================
    # 1. POSITIVE E2E — custom roles (random suffix per run keeps names unique)
    # =========================================================================

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a Patient Care Custom custom role user
        Given the admin has created a custom role "Patient Care Custom" granting "Patient Management, Reports" with "no" clinic assignment
        When the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the custom role
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the custom role
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a Clinic Operations Custom custom role user
        Given the admin has created a custom role "Clinic Operations Custom" granting "Patient Management, Clinic Management" with "Single" clinic assignment
        When the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the custom role
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the custom role
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a Reporting Admin Custom custom role user
        Given the admin has created a custom role "Reporting Admin Custom" granting "Patient Management, Reports" with "no" clinic assignment
        When the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the custom role
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the custom role
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a Monitoring Admin Custom custom role user
        Given the admin has created a custom role "Monitoring Admin Custom" granting "Patient Management, Special Notes, Reports" with "Single" clinic assignment
        When the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the custom role
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the custom role
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a Executive Admin Custom custom role user
        Given the admin has created a custom role "Executive Admin Custom" granting "Admin Management, User Management, Role Management, Patient Management, Clinic Management, Reports" with "no" clinic assignment
        When the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the custom role
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the custom role
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a Billing Officer Custom custom role user
        Given the admin has created a custom role "Billing Officer Custom" granting "Patient Management, Billing" with "Multiple" clinic assignment
        When the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the custom role
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the custom role
        And the new user should not appear in the "Pending" users sub-tab

    # =========================================================================
    # 2. POSITIVE E2E — seeded (system) roles
    # Executive Admin is covered under NEGATIVE: the app never offers these
    # actions on an Executive Admin user.
    # =========================================================================

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Reporting Admin user
        When the admin adds a new user with the seeded "Reporting Admin" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Reporting Admin"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Reporting Admin"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Billing Admin user
        When the admin adds a new user with the seeded "Billing Admin" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Billing Admin"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Billing Admin"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Monitoring Admin user
        When the admin adds a new user with the seeded "Monitoring Admin" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Monitoring Admin"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Monitoring Admin"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Elevated Supervisor user
        When the admin adds a new user with the seeded "Elevated Supervisor" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Elevated Supervisor"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Elevated Supervisor"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Monitoring Supervisor user
        When the admin adds a new user with the seeded "Monitoring Supervisor" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Monitoring Supervisor"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Monitoring Supervisor"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Nurse user
        When the admin adds a new user with the seeded "Nurse" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Nurse"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Nurse"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded NXTSTIM Nurse user
        When the admin adds a new user with the seeded "NXTSTIM Nurse" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "NXTSTIM Nurse"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "NXTSTIM Nurse"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Support Staff user
        When the admin adds a new user with the seeded "Support Staff" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Support Staff"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Support Staff"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Billing Officer user
        When the admin adds a new user with the seeded "Billing Officer" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Billing Officer"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Billing Officer"
        And the new user should not appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that the admin can deactivate and reactivate a seeded Security Privacy Officer user
        When the admin adds a new user with the seeded "Security Privacy Officer" role
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the role "Security Privacy Officer"
        And the "Pending" row actions for the new user should be "Resend Email"
        When the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the "Active" row actions for the new user should be "View Details, Mark as Inactive"
        When the admin marks the new user as inactive
        Then the confirmation dialog should have warned "This user will lose access to the portal until reactivated"
        And a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the "Inactive" row actions for the new user should be "View Details, Reactivate"
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the users list should have switched to the "Pending" sub-tab
        And the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        # Read while the Active tab is still selected: the role check looks the
        # user up on whichever sub-tab is currently open.
        And the new user should have the role "Security Privacy Officer"
        And the new user should not appear in the "Pending" users sub-tab

    # =========================================================================
    # 3. POSITIVE E2E — a custom-role actor, permissions edited per target group
    # =========================================================================

    @Smoke
    Scenario: Verify that a Admin Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Reporting Admin user
        Given the admin has created a custom role "Admin Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Admins, Make Admins Inactive, Reactivate Inactive Admins" under "Admin Management > Admins"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Reporting Admin" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Reporting Admin"

    @Smoke
    Scenario: Verify that a Admin Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Billing Admin user
        Given the admin has created a custom role "Admin Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Admins, Make Admins Inactive, Reactivate Inactive Admins" under "Admin Management > Admins"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Billing Admin" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Billing Admin"

    @Smoke
    Scenario: Verify that a Admin Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Monitoring Admin user
        Given the admin has created a custom role "Admin Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Admins, Make Admins Inactive, Reactivate Inactive Admins" under "Admin Management > Admins"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Monitoring Admin" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Monitoring Admin"

    @Smoke
    Scenario: Verify that a Supervisor Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Elevated Supervisor user
        Given the admin has created a custom role "Supervisor Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Supervisors, Make Supervisors Inactive, Reactivate Inactive Supervisors" under "Supervisor Management > Supervisor"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Elevated Supervisor" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Elevated Supervisor"

    @Smoke
    Scenario: Verify that a Supervisor Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Monitoring Supervisor user
        Given the admin has created a custom role "Supervisor Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Supervisors, Make Supervisors Inactive, Reactivate Inactive Supervisors" under "Supervisor Management > Supervisor"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Monitoring Supervisor" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Monitoring Supervisor"

    @Smoke
    Scenario: Verify that a Nurse Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Nurse user
        Given the admin has created a custom role "Nurse Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Nurses, Make Nurses Inactive, Reactivate Inactive Nurses" under "Nurse Management > Nurses"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Nurse" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Nurse"

    @Smoke
    Scenario: Verify that a Nurse Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded NXTSTIM Nurse user
        Given the admin has created a custom role "Nurse Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Nurses, Make Nurses Inactive, Reactivate Inactive Nurses" under "Nurse Management > Nurses"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "NXTSTIM Nurse" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "NXTSTIM Nurse"

    @Smoke
    Scenario: Verify that a Support Staff Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Support Staff user
        Given the admin has created a custom role "Support Staff Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Support Staff, Make Support Staff Inactive, Reactivate Inactive Support Staff" under "Support Staff Management > Support Staff"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Support Staff" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Support Staff"

    @Smoke
    Scenario: Verify that a Officer Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Billing Officer user
        Given the admin has created a custom role "Officer Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Admins, Make Admins Inactive, Reactivate Inactive Admins" under "Admin Management > Admins"
        And the admin has edited that custom role to grant "View Users, Mark User as Inactive, Reactivate Inactive User" under "User Management > Users"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Billing Officer" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Billing Officer"

    @Smoke
    Scenario: Verify that a Officer Manager Custom user whose role is edited to allow it can deactivate and reactivate a seeded Security Privacy Officer user
        Given the admin has created a custom role "Officer Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Admins, Make Admins Inactive, Reactivate Inactive Admins" under "Admin Management > Admins"
        And the admin has edited that custom role to grant "View Users, Mark User as Inactive, Reactivate Inactive User" under "User Management > Users"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Security Privacy Officer" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the role "Security Privacy Officer"

    @Smoke
    Scenario: Verify that a User Manager Custom user whose role is edited to allow it can deactivate and reactivate a Reporting Admin Custom user
        Given the admin has created a custom role "User Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Users, Mark User as Inactive, Reactivate Inactive User" under "User Management > Users"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin has created a custom role "Reporting Admin Custom" granting "Patient Management, Reports" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the custom role

    @Smoke
    Scenario: Verify that a User Manager Custom user whose role is edited to allow it can deactivate and reactivate a Billing Officer Custom user
        Given the admin has created a custom role "User Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Users, Mark User as Inactive, Reactivate Inactive User" under "User Management > Users"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin has created a custom role "Billing Officer Custom" granting "Patient Management, Billing" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        And the acting user should see the "Inactive" row actions "View Details, Reactivate" for the new user
        When the acting user reactivates the new user
        Then the reactivation dialog and success message should name the new user
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the custom role

    # =========================================================================
    # 4. NEGATIVE
    # =========================================================================

    @Smoke
    Scenario: Verify that a seeded Executive Admin user cannot be marked inactive from the Users list
        When the admin adds a new user with the seeded "Executive Admin" role
        And the new user activates their account with the one-time password from the "Get Started" email
        Then the new user should appear in the "Active" users sub-tab
        And the "Active" row actions for the new user should be "View Details"

    @Smoke
    Scenario: Verify that a Pending user cannot be marked inactive before activating
        Given the admin has created a custom role "Pending Check Custom" granting "Patient Management" with "no" clinic assignment
        And the admin adds a new user with that custom role
        Then the new user should appear in the "Pending" users sub-tab
        And the "Pending" row actions for the new user should be "Resend Email"
        And the new user should not appear in the "Active" users sub-tab

    @Smoke
    Scenario: Verify that cancelling Mark as Inactive and Reactivate leaves the user where they were
        Given the admin has created a custom role "Cancel Check Custom" granting "Patient Management" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the admin opens "Mark as Inactive" for the new user and cancels it
        Then the new user should appear in the "Active" users sub-tab
        And the new user should not appear in the "Inactive" users sub-tab
        When the admin marks the new user as inactive
        And the admin opens "Reactivate" for the new user and cancels it
        Then the new user should appear in the "Inactive" users sub-tab
        And the new user should not appear in the "Pending" users sub-tab
        And the new user should not be able to log in with their last password

    @Smoke
    Scenario: Verify that a custom role user with only the view permission cannot deactivate or reactivate anyone
        Given the admin has created a custom role "View Only Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Users" under "User Management > Users"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        Given the admin has created a custom role "View Only Target Custom" granting "Patient Management" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details" for the new user
        When the admin marks the new user as inactive
        Then the acting user should see the "Inactive" row actions "View Details" for the new user

    @Smoke
    Scenario: Verify that a custom role user allowed to inactivate but not reactivate cannot reactivate
        Given the admin has created a custom role "Inactivate Only Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Users, Mark User as Inactive" under "User Management > Users"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        Given the admin has created a custom role "Inactivate Only Target Custom" granting "Patient Management" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details, Mark as Inactive" for the new user
        When the acting user marks the new user as inactive
        Then a success message "User marked as inactive successfully." should confirm the row action
        And the acting user should see the "Inactive" row actions "View Details" for the new user
        # The account itself is reactivatable — only this actor may not do it.
        When the admin reactivates the new user
        Then the new user should appear in the "Pending" users sub-tab

    @Smoke
    Scenario: Verify that permissions for one role group do not allow deactivating a user of another group
        Given the admin has created a custom role "Admin Manager Custom" granting "Patient Management" with "no" clinic assignment
        And the admin has edited that custom role to grant "View Admins, Make Admins Inactive, Reactivate Inactive Admins" under "Admin Management > Admins"
        And the admin has edited that custom role to grant "View Nurses" under "Nurse Management > Nurses"
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        And the new user becomes the acting user
        And the admin adds a new user with the seeded "Nurse" role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the acting user signs in and opens the Users page
        Then the acting user should see the "Active" row actions "View Details" for the new user

    # =========================================================================
    # 5. EDGE CASES
    # =========================================================================

    @Smoke
    Scenario: Verify that a user can be deactivated and reactivated twice in a row
        Given the admin has created a custom role "Repeat Cycle Custom" granting "Patient Management" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the admin marks the new user as inactive
        And the admin reactivates the new user
        And the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        When the admin marks the new user as inactive
        Then the new user should appear in the "Inactive" users sub-tab
        And the new user should not be able to log in with their last password
        When the admin reactivates the new user
        Then the new user should appear in the "Pending" users sub-tab
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
        And the new user should have the custom role

    @Smoke
    Scenario: Verify that a reactivated user can no longer use their original one-time password or old password
        Given the admin has created a custom role "Revoked Credentials Custom" granting "Patient Management" with "no" clinic assignment
        And the admin adds a new user with that custom role
        And the new user activates their account with the one-time password from the "Get Started" email
        When the admin marks the new user as inactive
        And the admin reactivates the new user
        Then the new user should not be able to log in with their original one-time password
        And the new user should not be able to log in with their last password
        When the new user activates their account with the one-time password from the "Account Reactivation" email
        Then the new user should appear in the "Active" users sub-tab
