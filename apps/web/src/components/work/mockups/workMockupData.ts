// SPDX-License-Identifier: Apache-2.0

export type MockWorkType = "video" | "music" | "game" | "comic";

export interface MockCredit {
	role: string;
	name: string;
}

export interface MockReview {
	author: string;
	score: string;
	body: string;
}

export interface MockCollaboratorProfile {
	name: string;
	handle: string;
	avatar?: string;
}

export interface MockWork {
	type: MockWorkType;
	kindLabel: string;
	title: string;
	creator: string;
	handle: string;
	avatar?: string;
	access: string;
	released: string;
	originallyReleased: string;
	description: string[];
	credits: MockCredit[];
	collaborators: string[];
	collaboratorProfiles?: MockCollaboratorProfile[];
	tags: string[];
	mediaLabel: string;
	mediaDetail: string;
	image: string;
	reviews: MockReview[];
	rating: string;
	captionSummary: string;
	version: string;
	fileName?: string;
	fileSize?: string;
	container?: { title: string; slug: string };
}

export const MOCK_WORKS: Record<MockWorkType, MockWork> = {
	video: {
		type: "video",
		kindLabel: "Video",
		title: "The Crash",
		creator: "Parker Davis",
		handle: "parkerhdavis.com",
		avatar: "/images/parker.jpg",
		access: "Yours",
		released: "October 19, 2026",
		originallyReleased: "October 1, 2018",
		description: [
			"A live, one-take performance of The Crash, recorded at home with an electric guitar, a microphone, and very little concern for doing it the easy way.",
			"The song sits in the space between impact and stillness: the moment when the noise has passed and you finally hear what it meant.",
		],
		credits: [
			{ role: "Composed by", name: "Parker Davis" },
			{ role: "Performed by", name: "Parker Davis" },
			{ role: "Produced by", name: "Parker Davis" },
		],
		collaborators: ["Parker Davis"],
		collaboratorProfiles: [
			{ name: "Parker Davis", handle: "parkerhdavis.com", avatar: "/images/parker.jpg" },
		],
		tags: ["Acoustic", "Live performance", "Singer-songwriter"],
		mediaLabel: "3:42",
		mediaDetail: "1080p · English captions",
		image: "/images/parker.jpg",
		reviews: [
			{
				author: "Mira Chen",
				score: "5 / 5",
				body: "The unpolished edges make the performance feel close and immediate.",
			},
		],
		rating: "General",
		captionSummary: "English captions available.",
		version: "Released October 19, 2026",
	},
	music: {
		type: "music",
		kindLabel: "Music",
		title: "Minimum (Audio)",
		creator: "Parker Davis",
		handle: "parkerhdavis.com",
		avatar: "/images/parker.jpg",
		access: "Public Access",
		released: "October 17, 2026",
		originallyReleased: "November 9, 2017",
		description: [
			"Composed, performed, and produced by Parker Davis. Originally recorded on November 9, 2017.",
			"Minimum strips the arrangement back to a small rhythmic figure and lets the spaces between its repetitions carry the melody.",
		],
		credits: [
			{ role: "Composed by", name: "Parker Davis" },
			{ role: "Performed by", name: "Parker Davis" },
			{ role: "Produced by", name: "Parker Davis" },
		],
		collaborators: ["Parker Davis"],
		collaboratorProfiles: [
			{ name: "Parker Davis", handle: "parkerhdavis.com", avatar: "/images/parker.jpg" },
		],
		tags: ["Electronic", "Instrumental", "Minimal"],
		mediaLabel: "4:16",
		mediaDetail: "MP3 · Lyrics available",
		image: "/images/work-mockups/minimum-cover.svg",
		reviews: [
			{
				author: "Noah Williams",
				score: "4 / 5",
				body: "A patient track. The small changes near the midpoint reward listening closely.",
			},
		],
		rating: "General",
		captionSummary: "Lyrics available.",
		version: "Released October 17, 2026",
	},
	game: {
		type: "game",
		kindLabel: "Game",
		title: "Abattoir of You and I",
		creator: "Amaiguri",
		handle: "amaiguri",
		access: "Public Access",
		released: "November 10, 2026",
		originallyReleased: "July 21, 2026",
		description: [
			"Where the cattle are slaughtered all too soon…",
			"You were born poisoned in a city that's a slaughterhouse. You will die here, with your siblings. But your Mother has found the Cure…",
			"A tiny RPG in an underground city made for the Toasty Time Game Jam 2!",
		],
		credits: [
			{ role: "Design and development", name: "Amaiguri" },
			{ role: "Writing", name: "Amaiguri" },
			{ role: "Art", name: "Amaiguri" },
		],
		collaborators: ["Amaiguri"],
		collaboratorProfiles: [{ name: "Amaiguri", handle: "amaiguri" }],
		tags: ["RPG", "Surreal", "Game jam"],
		mediaLabel: "Windows",
		mediaDetail: "Version 1.1 · 286.2 MB",
		image: "/images/work-mockups/abattoir-cover.svg",
		reviews: [
			{
				author: "Rowan",
				score: "5 / 5",
				body: "Strange, economical, and much more affecting than its tiny scale suggests.",
			},
		],
		rating: "Mature",
		captionSummary: "No timed dialogue. Content notes available.",
		version: "Version 1.1 · November 10, 2026",
		fileName: "Abattoir of You and I.zip",
		fileSize: "286.2 MB",
		container: { title: "Toasty Time Game Jam 2", slug: "toasty-time-game-jam-2" },
	},
	comic: {
		type: "comic",
		kindLabel: "Comic",
		title: "Priming the Charge — Prologue",
		creator: "Parker Davis",
		handle: "parkerhdavis.com",
		avatar: "/images/parker.jpg",
		access: "Public Access",
		released: "October 19, 2026",
		originallyReleased: "February 1, 2019",
		description: [
			"In the aftermath of Earth's downfall, young doctor Alice Paine is desperate for purpose. Drifting through space on massive transport ships carrying transplanted societies, humanity is struggling to reclaim the lives it left back on Earth.",
			"In spite of this, Alice has all the trappings of a happy life—the friends, the apartment, the job—but she's unhappy. She yearns to help people, but for the life of her, she can't seem to get started. Around every corner, Alice finds a new reason to begin again.",
		],
		credits: [
			{ role: "Written by", name: "Parker Davis" },
			{ role: "Illustrated by", name: "Tom Edwards" },
		],
		collaborators: ["Parker Davis", "Tom Edwards"],
		collaboratorProfiles: [
			{ name: "Parker Davis", handle: "parkerhdavis.com", avatar: "/images/parker.jpg" },
			{ name: "Tom Edwards", handle: "tomedwards" },
		],
		tags: ["Science fiction", "Graphic novel", "Prologue"],
		mediaLabel: "24 pages",
		mediaDetail: "Two-Up · Fit to Page",
		image: "/images/work-mockups/priming-cover.svg",
		reviews: [
			{
				author: "Jules Hart",
				score: "4 / 5",
				body: "The prologue makes Alice's restlessness feel as vast as the setting.",
			},
		],
		rating: "General",
		captionSummary: "Page text can be selected. Keyboard navigation available.",
		version: "Released October 19, 2026",
		container: { title: "Priming the Charge", slug: "priming-the-charge" },
	},
};

export const MOCK_WORK_TYPES: MockWorkType[] = ["video", "music", "game", "comic"];
