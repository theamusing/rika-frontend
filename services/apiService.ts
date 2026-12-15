
import { API_BASE, SUPABASE_FUNCTIONS_URL, SUPABASE_PUBLISHABLE_KEY } from '../constants.ts';
import { AnimationV2Params, GalleryItem, GalleryJobType, GalleryMethod, Job } from '../types.ts';

class ApiService {
  private token: string | null = null;
  private inFlight = new Map<string, Promise<any>>();
  private lastGlobalRequestTime = 0;
  
  // Reduced from 750ms to 200ms to allow faster sequential loading (e.g. credits + history)
  private readonly GLOBAL_MIN_INTERVAL = 200; 
  private readonly MAX_RETRIES = 2;

  setToken(token: string) {
    this.token = token;
  }

  private async sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private async request(method: string, endpoint: string, body?: any, retryCount = 0): Promise<any> {
    const key = `${method}:${endpoint}:${JSON.stringify(body || '')}`;
    
    const baseUrl = API_BASE.endsWith('/') ? API_BASE : `${API_BASE}/`;
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
    const url = `${baseUrl}${cleanEndpoint}`;

    if (this.inFlight.has(key)) {
      return this.inFlight.get(key);
    }

    const requestPromise = (async () => {
      const now = Date.now();
      const elapsed = now - this.lastGlobalRequestTime;
      if (elapsed < this.GLOBAL_MIN_INTERVAL) {
        await this.sleep(this.GLOBAL_MIN_INTERVAL - elapsed);
      }
      this.lastGlobalRequestTime = Date.now();

      const headers: Record<string, string> = {
        'Accept': 'application/json',
      };
      
      if (body && (method === 'POST' || method === 'PUT')) {
        headers['Content-Type'] = 'application/json';
      }

      if (this.token) {
        headers['Authorization'] = `Bearer ${this.token}`;
      }

      try {
        const response = await fetch(url, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          mode: 'cors',
          credentials: 'omit',
        });

        if (response.status === 429) {
          if (retryCount < this.MAX_RETRIES) {
            const backoff = Math.pow(2, retryCount) * 1000;
            await this.sleep(backoff);
            this.inFlight.delete(key);
            return this.request(method, endpoint, body, retryCount + 1);
          }
          throw new Error("Too many requests. Please wait.");
        }

        if (!response.ok) {
          let errorDetail = `Error ${response.status}`;
          try {
            const data = await response.json();
            if (typeof data.detail === 'string') errorDetail = data.detail;
            else if (typeof data.message === 'string') errorDetail = data.message;
          } catch (e) {}

          const isClockSkewError = errorDetail.toLowerCase().includes('not yet valid') || errorDetail.toLowerCase().includes('iat');
          if (isClockSkewError && retryCount < this.MAX_RETRIES) {
            console.warn(`[API] Clock skew detected (iat). Retrying in 1.5s... (Attempt ${retryCount + 1})`);
            await this.sleep(1500); 
            this.inFlight.delete(key);
            return this.request(method, endpoint, body, retryCount + 1);
          }

          throw new Error(errorDetail);
        }

        return await response.json();
      } catch (error: any) {
        if (error.message === 'Failed to fetch') {
          console.error(`CORS or Network Error detected for ${url}.`);
        }

        // A dropped response may already have charged and queued this edit.
        if (endpoint !== 'edit-animation' && !endpoint.endsWith('/retry-edit') && error.message === 'Failed to fetch' && retryCount < this.MAX_RETRIES) {
          await this.sleep(1000);
          this.inFlight.delete(key);
          return this.request(method, endpoint, body, retryCount + 1);
        }

        throw error;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, requestPromise);
    return requestPromise;
  }

  async getCredits() {
    return this.request('GET', 'credits');
  }

  async checkHealth(): Promise<boolean> {
    try {
      // Use a lightweight request to check if the server is up
      // We use 'credits' because it's a valid endpoint, but we don't care about the result
      // If it returns 401/403 it still means the server is UP. 
      // Only network errors or 5xx (sometimes) mean it's DOWN.
      // However, for a simple "ping", we can just try to fetch the base URL or a known public endpoint.
      const baseUrl = API_BASE.endsWith('/') ? API_BASE : `${API_BASE}/`;
      const response = await fetch(baseUrl, { method: 'GET', mode: 'cors' });
      // If we get any response, even a 404 or 401, the server is reachable.
      return response.status < 500;
    } catch (e) {
      return false;
    }
  }

  async generate(image_base64: string[], params: any) {
    return this.request('POST', 'generate', { image_base64, params });
  }

  async generateV2(image_base64: string[], params: AnimationV2Params) {
    return this.request('POST', 'generate-v2', { image_base64, params });
  }

  async generateCharacter(image_base64: string[] | null, params: any) {
    return this.request('POST', 'generate-character', { image_base64, params });
  }

  async generateItem(image_base64: string[] | null, params: any) {
    return this.request('POST', 'generate-item', { image_base64, params });
  }

  async editImage(image_base64: string[], params: { prompt: string; pixel_size: string; image_type: 'character' | 'item' }): Promise<{ gen_id: string }> {
    return this.request('POST', 'edit-image', { image_base64, params });
  }

  async retryFailedEdit(genId: string): Promise<{ gen_id: string }> {
    return this.request('POST', `history/${encodeURIComponent(genId)}/retry-edit`);
  }

  async editAnimation(image_base64: string, prompt: string, frame_count: number, version: 1 | 2): Promise<{ gen_id: string }> {
    return this.request('POST', 'edit-animation', { image_base64, prompt, frame_count, version });
  }

  async generateMap(image_base64: string[] | null, params: any) {
    return this.request('POST', 'generate-map', { image_base64, params });
  }

  async getJobInfo(genId: string): Promise<Job> {
    return this.request('GET', `jobs/${genId}`);
  }

  async getHistory(start: number = 0, k: number = 20, get_liked: boolean = false, job_type?: string): Promise<{ jobs: Job[] }> {
    let url = `history?start=${start}&k=${k}&get_liked=${get_liked}`;
    if (job_type) url += `&job_type=${job_type}`;
    return this.request('GET', url);
  }

  async getHistoryNum(get_liked: boolean = false, job_type?: string): Promise<{ total: number }> {
    let url = `history_num?get_liked=${get_liked}`;
    if (job_type) url += `&job_type=${job_type}`;
    return this.request('POST', url);
  }

  async getGallery(method: GalleryMethod, k = 20, jobType?: GalleryJobType): Promise<{ method: GalleryMethod; items: GalleryItem[] }> {
    const query = new URLSearchParams({ method, k: String(k) });
    if (jobType) query.set('job_type', jobType);
    return this.request('GET', `gallery?${query}`);
  }

  async getGalleryVisibility(generationId: string): Promise<{ visible: boolean; post_id: string | null }> {
    return this.request('GET', `gallery/visibility/${encodeURIComponent(generationId)}`);
  }

  async getGalleryLikedIds(postIds: string[]): Promise<string[]> {
    if (!postIds.length || !this.token) return [];
    const result = await this.request('GET', `gallery/likes?post_ids=${encodeURIComponent(postIds.join(','))}`);
    return result.liked_ids || [];
  }

  private async galleryMutation(name: string, body: object): Promise<any> {
    if (!this.token) throw new Error('Please log in first');
    const response = await fetch(`${SUPABASE_FUNCTIONS_URL}${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.token}`,
        'apikey': SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify(body),
      mode: 'cors',
      credentials: 'omit',
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || result.message || `Request failed (${response.status})`);
    }
    return response.json();
  }

  async setGalleryVisibility(generationId: string, visible: boolean): Promise<{ visible: boolean; post_id: string | null }> {
    return this.galleryMutation('set-gallery-visibility', { generation_id: generationId, visible });
  }

  async setGalleryLike(postId: string, liked: boolean): Promise<void> {
    await this.galleryMutation('set-gallery-like', { post_id: postId, liked });
  }

  async deleteHistory(genId: string): Promise<any> {
    return this.request('DELETE', `history/${genId}`);
  }
  
  async listApiKeys(): Promise<{ api_keys: any[] }> {
    return this.request('GET', 'api-keys');
  }

  async createApiKey(name: string): Promise<any> {
    return this.request('POST', 'api-keys', { name });
  }

  async deleteApiKey(apiKeyId: string): Promise<any> {
    return this.request('DELETE', `api-keys/${apiKeyId}`);
  }

  async setLiked(generationId: string, liked: boolean, retryCount = 0): Promise<any> {
    const url = `${SUPABASE_FUNCTIONS_URL}set-liked`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.token}`,
      'apikey': SUPABASE_PUBLISHABLE_KEY,
    };
    
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ generation_id: generationId, liked }),
        mode: 'cors',
        credentials: 'omit',
      });

      if (!response.ok) {
        let detail = response.statusText;
        try {
          const data = await response.json();
          detail = data.detail || data.message || detail;
        } catch (e) {}
        throw new Error(`Failed to set liked status: ${detail}`);
      }
      return response.json();
    } catch (error: any) {
      if (error.message === 'Failed to fetch' && retryCount < this.MAX_RETRIES) {
        await this.sleep(1000);
        return this.setLiked(generationId, liked, retryCount + 1);
      }
      throw error;
    }
  }
}

export const apiService = new ApiService();
