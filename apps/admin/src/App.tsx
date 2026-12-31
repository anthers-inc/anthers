// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's routes. Everything but sign-in is behind an admin session, and the Accounts
 * section is additionally super-admin only, which the API enforces as well.
 */
import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import { Loading } from "./components/ui";
import { useSession } from "./lib/session";
import Accounts from "./pages/Accounts";
import AtProtoRecords from "./pages/AtProtoRecords";
import ClosePackage from "./pages/books/ClosePackage";
import Disputes from "./pages/books/Disputes";
import RecurringWork from "./pages/books/RecurringWork";
import SalesTaxWorksheet from "./pages/books/SalesTax";
import SalesTaxForecast from "./pages/books/SalesTaxForecast";
import FinancialPlan from "./pages/FinancialPlan";
import Home from "./pages/Home";
import Infrastructure from "./pages/Infrastructure";
import EmailLibrary from "./pages/infrastructure/EmailLibrary";
import FailedMail from "./pages/infrastructure/FailedMail";
import IssueReports from "./pages/infrastructure/IssueReports";
import SendOneOffEmail from "./pages/infrastructure/SendOneOffEmail";
import AbuseReports from "./pages/legal/AbuseReports";
import Dmca from "./pages/legal/Dmca";
import LegalHolds from "./pages/legal/LegalHolds";
import Quarantine from "./pages/legal/Quarantine";
import RightsRequests from "./pages/legal/RightsRequests";
import BadgeBlocklist from "./pages/moderation/BadgeBlocklist";
import ModerationQueue from "./pages/moderation/ModerationQueue";
import NotPublishedAppeals from "./pages/moderation/NotPublishedAppeals";
import People from "./pages/moderation/People";
import RatingAppeals from "./pages/moderation/RatingAppeals";
import SignIn from "./pages/SignIn";
import Traffic from "./pages/Traffic";
import Users from "./pages/Users";

export default function App() {
	const { account, loading } = useSession();

	if (loading) return <Loading />;
	if (!account) return <SignIn />;

	return (
		<Routes>
			<Route element={<Layout />}>
				<Route index element={<Home />} />
				<Route path="traffic" element={<Traffic />} />
				<Route path="users" element={<Users />} />
				<Route path="legal/rights-requests" element={<RightsRequests />} />
				<Route path="legal/quarantine" element={<Quarantine />} />
				<Route path="legal/abuse-reports" element={<AbuseReports />} />
				<Route path="legal/dmca" element={<Dmca />} />
				<Route path="legal/dmca/:id" element={<Dmca />} />
				<Route path="legal/holds" element={<LegalHolds />} />
				<Route path="moderation" element={<ModerationQueue />} />
				<Route path="moderation/noun-blocklist" element={<BadgeBlocklist />} />
				<Route path="moderation/appeals" element={<RatingAppeals />} />
				<Route path="moderation/not-published-appeals" element={<NotPublishedAppeals />} />
				<Route path="moderation/people" element={<People />} />
				<Route path="moderation/people/:id" element={<People />} />
				<Route path="infrastructure" element={<Infrastructure />} />
				<Route path="infrastructure/atproto" element={<AtProtoRecords />} />
				<Route path="infrastructure/failed-mail" element={<FailedMail />} />
				<Route path="infrastructure/email-library" element={<EmailLibrary />} />
				<Route path="infrastructure/email-library/compose" element={<SendOneOffEmail />} />
				<Route path="issues" element={<IssueReports />} />
				<Route path="books/sales-tax" element={<SalesTaxWorksheet />} />
				<Route path="books/sales-tax-forecast" element={<SalesTaxForecast />} />
				<Route path="books/close-package" element={<ClosePackage />} />
				<Route path="books/recurring" element={<RecurringWork />} />
				<Route path="books/disputes" element={<Disputes />} />
				<Route path="financial-plan" element={<FinancialPlan />} />
				<Route
					path="accounts"
					element={account.isSuperAdmin ? <Accounts /> : <Navigate to="/" replace />}
				/>
				<Route path="*" element={<Navigate to="/" replace />} />
			</Route>
		</Routes>
	);
}
