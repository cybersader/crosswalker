/** A blank or proposed mapping awaits review. Count other recorded states
 * conservatively, including in-progress work and legacy table decisions. */
export function hasMappingReview(status: unknown): status is string {
	return typeof status === 'string' && status.trim() !== '' && status !== 'proposed';
}
