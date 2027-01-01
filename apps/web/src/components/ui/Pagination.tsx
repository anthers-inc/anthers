// SPDX-License-Identifier: Apache-2.0
interface PaginationProps {
	count: number;
	next: string | null;
	previous: string | null;
	currentPage: number;
	onPageChange: (page: number) => void;
	pageSize?: number;
}

export default function Pagination({
	count,
	next,
	previous,
	currentPage,
	onPageChange,
	pageSize = 20,
}: PaginationProps) {
	const totalPages = Math.ceil(count / pageSize);

	if (totalPages <= 1) return null;

	return (
		<nav aria-label="Pagination" className="mt-8 flex justify-center">
			<div className="join">
				<button
					type="button"
					className="btn btn-sm join-item"
					disabled={!previous}
					onClick={() => onPageChange(currentPage - 1)}
				>
					Previous
				</button>
				<span className="join-item flex items-center border border-base-300 bg-base-100 px-4 text-sm text-base-content/70">
					Page {currentPage} of {totalPages}
				</span>
				<button
					type="button"
					className="btn btn-sm join-item"
					disabled={!next}
					onClick={() => onPageChange(currentPage + 1)}
				>
					Next
				</button>
			</div>
		</nav>
	);
}
