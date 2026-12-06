import { VIDEO_EAGER_PARAM, VIDEO_EAGER_POSTER, VIDEO_EAGER_STREAM, enrichMedia, isCloudinaryUrl, thumb, toHttps, videoPoster, videoStream } from '../src/common/utils/media-url';

const IMG = 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1796541606/freshbhoj/meals/abc.jpg';
const VID = 'https://res.cloudinary.com/demo/video/upload/q_auto/v1796541543/freshbhoj/reels/xyz.mp4';

describe('media-url helpers', () => {
  it('thumb replaces the transformation segment (never stacks) and is idempotent', () => {
    const t = thumb(IMG, 400)!;
    expect(t).toBe('https://res.cloudinary.com/demo/image/upload/w_400,c_fill,f_auto,q_auto/v1796541606/freshbhoj/meals/abc.jpg');
    expect(thumb(t, 400)).toBe(t);
    expect(thumb(IMG, 200, 150)).toContain('/upload/w_200,h_150,c_fill,f_auto,q_auto/v1796541606/');
  });

  it('thumb handles URLs with no transformation or with unrelated ones', () => {
    expect(thumb('https://res.cloudinary.com/demo/image/upload/v1/a/b.png', 300)).toBe(
      'https://res.cloudinary.com/demo/image/upload/w_300,c_fill,f_auto,q_auto/v1/a/b.png');
    expect(thumb('https://res.cloudinary.com/demo/image/upload/c_scale,w_2000/v1/a/b.png', 300)).toBe(
      'https://res.cloudinary.com/demo/image/upload/w_300,c_fill,f_auto,q_auto/v1/a/b.png');
  });

  it('videoPoster gives a first-frame jpg of the same public id; videoStream a smaller mp4', () => {
    expect(videoPoster(VID)).toBe('https://res.cloudinary.com/demo/video/upload/so_0,f_jpg,w_720,q_auto/v1796541543/freshbhoj/reels/xyz.jpg');
    expect(videoStream(VID)).toBe('https://res.cloudinary.com/demo/video/upload/q_auto:good,w_720,vc_auto/v1796541543/freshbhoj/reels/xyz.mp4');
    expect(videoPoster(videoPoster(VID))).toBe(videoPoster(VID)); // an image url is passed through
    expect(videoStream(videoStream(VID))).toBe(videoStream(VID));
    expect(thumb(VID, 480)).toBe(videoPoster(VID, 480)); // thumb of a video is its poster
  });

  it('passes non-Cloudinary URLs through and keeps null/empty null', () => {
    const other = 'https://cdn.example.com/a/b.jpg';
    expect(thumb(other)).toBe(other);
    expect(videoPoster(other)).toBe(other);
    expect(videoStream(other)).toBe(other);
    expect(thumb(null)).toBeNull();
    expect(thumb('')).toBeNull();
    expect(videoPoster(undefined)).toBeNull();
    expect(isCloudinaryUrl(other)).toBe(false);
    expect(isCloudinaryUrl(IMG)).toBe(true);
  });

  it('Unsplash photos get a width hint; http and protocol-relative become https', () => {
    expect(thumb('https://images.unsplash.com/photo-1?w=1200&q=80&auto=format&fit=crop', 400)).toContain('w=400');
    expect(toHttps('http://x.test/a.jpg')).toBe('https://x.test/a.jpg');
    expect(toHttps('//x.test/a.jpg')).toBe('https://x.test/a.jpg');
    expect(thumb('http://res.cloudinary.com/demo/image/upload/v1/a.jpg', 100)).toMatch(/^https:\/\/res\.cloudinary\.com\//);
  });

  it('enrichMedia adds derived fields additively, fills null thumbnails, never drops fields, and is idempotent', () => {
    const body = {
      items: [
        { videoUrl: VID, thumbnailUrl: null, caption: 'c', kitchen: { logoUrl: IMG, coverImage: null } },
        { mediaType: 'IMAGE', mediaUrl: IMG, thumbnailUrl: null },
        { mediaType: 'VIDEO', mediaUrl: VID, thumbnailUrl: 'keep-me' },
        { name: 'dish', images: [IMG, IMG] },
        { imageUrl: IMG },
        { when: new Date('2026-01-01') },
      ],
    };
    const before = JSON.stringify(body);
    enrichMedia(body);
    const [reel, storyImg, storyVid, meal, banner, dated] = body.items as any[];
    expect(reel.posterUrl).toContain('so_0,f_jpg');
    expect(reel.streamUrl).toContain('q_auto:good');
    expect(reel.thumbnailUrl).toContain('w_480'); // null thumbnail filled from the video poster
    expect(reel.kitchen.logoThumbUrl).toContain('w_160');
    expect(reel.kitchen.coverThumbUrl).toBeUndefined(); // null cover stays untouched
    expect(storyImg.thumbnailUrl).toContain('w_480');
    expect(storyVid.thumbnailUrl).toBe('keep-me');
    expect(storyVid.posterUrl).toBeDefined();
    expect(meal.thumbnailUrl).toContain('w_400');
    expect(banner.imageThumbUrl).toContain('w_480');
    expect(dated.when).toBeInstanceOf(Date);
    const once = JSON.stringify(body);
    enrichMedia(body);
    expect(JSON.stringify(body)).toBe(once);
    // everything that was there before is still there
    expect(JSON.parse(once).items[0].caption).toBe(JSON.parse(before).items[0].caption);
    expect(JSON.parse(once).items[3].images).toEqual(JSON.parse(before).items[3].images);
  });

  it('eager upload renditions are exactly the transformations videoStream()/videoPoster() put in URLs', () => {
    expect(videoStream(VID)).toContain(`/upload/${VIDEO_EAGER_STREAM}/`);
    expect(videoStream(VID)).toMatch(/\.mp4$/);
    expect(videoPoster(VID)).toContain(`/upload/${VIDEO_EAGER_POSTER}/`);
    expect(videoPoster(VID)).toMatch(/\.jpg$/);
    expect(VIDEO_EAGER_PARAM).toBe(`${VIDEO_EAGER_STREAM}/mp4|${VIDEO_EAGER_POSTER}/jpg`);
  });
});
