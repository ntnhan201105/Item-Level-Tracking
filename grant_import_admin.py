#!/usr/bin/env python3
"""Grant inventory import access to one existing Firebase Auth user. Dry run by default."""
import argparse
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uid", required=True, help="Firebase Authentication UID of the inventory administrator")
    parser.add_argument("--service-account", required=True)
    parser.add_argument("--project-id", default="item-level-tracking")
    parser.add_argument("--commit", action="store_true")
    args = parser.parse_args()
    try:
        from reset_all import init_firestore
        from firebase_admin import auth
        init_firestore(args.project_id, args.service_account)
        user = auth.get_user(args.uid)
        claims = dict(user.custom_claims or {})
        print(f"Project: {args.project_id}\nUser: {user.uid}\nEmail: {user.email}")
        print("Grant: inventoryAdmin=true; existing custom claims retained.")
        if args.commit:
            claims["inventoryAdmin"] = True
            auth.set_custom_user_claims(user.uid, claims)
            print("Granted. Click 'Kiểm tra lại quyền nhập hàng' in the app.")
        else:
            print("DRY RUN: nothing changed. Add --commit to grant access.")
        return 0
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
